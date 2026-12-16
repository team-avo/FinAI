import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { bankStatementUploads, organizations, type ZohoConnection } from "@/lib/db/schema";
import type { ZohoBankTransaction } from "@/lib/zoho/bank";

const listZohoStatementAccounts = vi.hoisted(() => vi.fn());
const listZohoBankTransactions = vi.hoisted(() => vi.fn());
const zohoFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/zoho/bank", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/zoho/bank")>()),
  listZohoStatementAccounts,
  listZohoBankTransactions,
}));
vi.mock("@/lib/zoho/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/zoho/client")>()),
  zohoFetch,
}));

import { getBankPnL } from "./pnl";
import type { ParsedStatement } from "./statement";
import { importStatementUpload } from "./statement-import";
import { findStatementUpload, saveStatementUpload } from "./statement-upload";

/**
 * Importing a WhatsApp statement against a real Postgres, with Zoho replaced
 * by an in-memory bank account that behaves like Zoho's import. Runs locally;
 * skipped in CI, which has no database.
 */
const ORG = "bank-statement-test";
const SENDER = "919800000001";
const conn = { id: "conn-test", orgId: ORG } as ZohoConnection;
const NOW = new Date("2026-12-14T04:00:00Z");

const HDFC = {
  account_id: "acc1",
  account_name: "HDFC Current",
  account_type: "bank",
  account_number: "XXXX5678",
  balance: 0,
};
const ICICI = {
  account_id: "acc2",
  account_name: "ICICI Current",
  account_type: "bank",
  account_number: "XXXX1234",
  balance: 0,
};

// What Zoho holds per account. Imports land uncategorised, from the books' side.
let zoho: Record<string, ZohoBankTransaction[]> = {};
let nextId = 1;

const statement: ParsedStatement = {
  from: "2026-12-01",
  to: "2026-12-05",
  accountLast4: undefined,
  balanceCheck: "ok",
  lines: [
    {
      date: "2026-12-01",
      amount: 120000,
      direction: "in",
      description: "NEFT CR ACME LABS",
      balance: 220000,
    },
    {
      date: "2026-12-02",
      amount: 25000,
      direction: "out",
      description: "SALARY NOV",
      balance: 195000,
    },
    {
      date: "2026-12-05",
      amount: 60000,
      direction: "out",
      description: "OFFICE RENT DEC",
      balance: 135000,
    },
  ],
};

const save = (sha = "a".repeat(64), s: ParsedStatement = statement) =>
  saveStatementUpload({
    orgId: ORG,
    sender: SENDER,
    fileName: "Acct_Statement.xls",
    sha256: sha,
    statement: s,
  });

describe.skipIf(!process.env.DATABASE_URL)("statement import", () => {
  afterAll(async () => {
    await db.delete(organizations).where(eq(organizations.id, ORG));
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    await db.delete(organizations).where(eq(organizations.id, ORG));
    await db.insert(organizations).values({ id: ORG, name: "Bank statement test" });
    zoho = { acc1: [], acc2: [] };
    nextId = 1;
    listZohoStatementAccounts.mockResolvedValue([HDFC]);
    listZohoBankTransactions.mockImplementation(
      async (_c, accountId: string) => zoho[accountId] ?? [],
    );
    zohoFetch.mockImplementation(
      async (
        _c,
        path: string,
        opts: {
          body: {
            account_id: string;
            transactions: {
              date: string;
              amount: number;
              debit_or_credit: string;
              description: string;
            }[];
          };
        },
      ) => {
        expect(path).toBe("/bankstatements");
        for (const t of opts.body.transactions) {
          zoho[opts.body.account_id].push({
            transaction_id: `z${nextId++}`,
            date: t.date,
            amount: t.amount,
            account_id: opts.body.account_id,
            status: "uncategorized",
            // Zoho lists it from the books' side: a statement credit is a debit to the bank account.
            debit_or_credit: t.debit_or_credit === "credit" ? "debit" : "credit",
            description: t.description,
          });
        }
        return { code: 0, message: "Your bank statement has been imported." };
      },
    );
  });

  it("asks which account even when there's only one, until the user names it", async () => {
    const upload = await save();
    expect(await importStatementUpload({ orgId: ORG, conn, upload, now: NOW })).toMatchObject({
      kind: "choose_account",
    });
    expect(zohoFetch).not.toHaveBeenCalled();
  });

  it("imports into the account the user named, and the P&L includes the lines at once", async () => {
    const upload = await save();
    const outcome = await importStatementUpload({
      orgId: ORG,
      conn,
      upload,
      accountId: "acc1",
      now: NOW,
    });

    expect(outcome).toMatchObject({ kind: "imported", imported: 3, skipped: 0, syncFailed: false });
    expect(zoho.acc1).toHaveLength(3);
    const [row] = await db
      .select()
      .from(bankStatementUploads)
      .where(eq(bankStatementUploads.id, upload.id));
    expect(row).toMatchObject({
      status: "imported",
      zohoAccountId: "acc1",
      importedCount: 3,
      skippedCount: 0,
    });

    const pnl = await getBankPnL(ORG, { from: "2026-12-01", to: "2026-12-05" });
    expect(pnl).toMatchObject({
      moneyIn: 120000,
      moneyOut: 85000,
      net: 35000,
      unsorted: { count: 3 },
    });
  });

  it("never imports the same file twice", async () => {
    const first = await save();
    await importStatementUpload({ orgId: ORG, conn, upload: first, accountId: "acc1", now: NOW });
    zohoFetch.mockClear();

    const again = await save();
    expect(again.id).toBe(first.id);
    expect(
      await importStatementUpload({ orgId: ORG, conn, upload: again, accountId: "acc1", now: NOW }),
    ).toMatchObject({
      kind: "already_imported",
    });
    expect(zohoFetch).not.toHaveBeenCalled();
  });

  it("leaves out lines the bank feed already brought in", async () => {
    zoho.acc1.push({
      transaction_id: "feed1",
      date: "2026-12-02",
      amount: 25000,
      account_id: "acc1",
      status: "categorized",
      debit_or_credit: "credit",
      offset_account_name: "Salaries",
    });
    const upload = await save();
    const outcome = await importStatementUpload({
      orgId: ORG,
      conn,
      upload,
      accountId: "acc1",
      now: NOW,
    });

    expect(outcome).toMatchObject({ kind: "imported", imported: 2, skipped: 1 });
    const pnl = await getBankPnL(ORG, { from: "2026-12-01", to: "2026-12-05" });
    expect(pnl).toMatchObject({ moneyIn: 120000, moneyOut: 85000 });
  });

  it("asks which account when there are several, then imports into the one picked", async () => {
    listZohoStatementAccounts.mockResolvedValue([HDFC, ICICI]);
    const upload = await save();

    expect(await importStatementUpload({ orgId: ORG, conn, upload, now: NOW })).toMatchObject({
      kind: "choose_account",
      unknownId: false,
    });
    const waiting = await findStatementUpload({ orgId: ORG, sender: SENDER, now: NOW });
    expect(waiting?.id).toBe(upload.id);

    const outcome = await importStatementUpload({
      orgId: ORG,
      conn,
      upload,
      accountId: "acc2",
      now: NOW,
    });
    expect(outcome).toMatchObject({ kind: "imported", imported: 3 });
    expect(zoho.acc2).toHaveLength(3);
    expect(zoho.acc1).toHaveLength(0);
    expect(await findStatementUpload({ orgId: ORG, sender: SENDER, now: NOW })).toBeNull();
  });

  it("picks the account whose number matches the statement", async () => {
    listZohoStatementAccounts.mockResolvedValue([HDFC, ICICI]);
    const upload = await save("b".repeat(64), { ...statement, accountLast4: "1234" });
    expect(await importStatementUpload({ orgId: ORG, conn, upload, now: NOW })).toMatchObject({
      kind: "imported",
      account: { account_id: "acc2" },
    });
  });

  it("hands the statement back when Zoho fails, so it can be tried again", async () => {
    zohoFetch.mockRejectedValueOnce(new Error("Zoho is down"));
    const upload = await save();

    await expect(
      importStatementUpload({ orgId: ORG, conn, upload, accountId: "acc1", now: NOW }),
    ).rejects.toThrow("Zoho is down");
    const [row] = await db
      .select()
      .from(bankStatementUploads)
      .where(eq(bankStatementUploads.id, upload.id));
    expect(row.status).toBe("ready");

    expect(
      await importStatementUpload({ orgId: ORG, conn, upload: row, accountId: "acc1", now: NOW }),
    ).toMatchObject({
      kind: "imported",
      imported: 3,
    });
  });
});
