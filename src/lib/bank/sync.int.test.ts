import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { bankTransactions, organizations, type ZohoConnection } from "@/lib/db/schema";
import type { ZohoBankTransaction } from "@/lib/zoho/bank";

const listZohoStatementAccounts = vi.hoisted(() => vi.fn());
const listZohoBankTransactions = vi.hoisted(() => vi.fn());
vi.mock("@/lib/zoho/bank", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/zoho/bank")>()),
  listZohoStatementAccounts,
  listZohoBankTransactions,
}));

import { getBankPnL } from "./pnl";
import { ensureBankData, getBankSyncState, syncBankTransactions } from "./sync";

/**
 * The sync against a real Postgres, with Zoho replaced by fixed statement
 * lines. Runs locally; skipped in CI, which has no database.
 */
const ORG = "bank-sync-test";
const conn = { id: "conn-test", orgId: ORG } as ZohoConnection;
const NOW = new Date("2026-12-11T04:00:00Z"); // 9:30 AM in India
const RANGE = { from: "2026-12-01", to: "2026-12-11" };

let lines: ZohoBankTransaction[] = [];
const line = (id: string, t: Partial<ZohoBankTransaction>): ZohoBankTransaction => ({
  transaction_id: id,
  date: "2026-12-08",
  amount: 1000,
  account_id: "acc1",
  ...t,
});

describe.skipIf(!process.env.DATABASE_URL)("bank sync", () => {
  beforeAll(async () => {
    await db
      .insert(organizations)
      .values({ id: ORG, name: "Bank sync test" })
      .onConflictDoNothing();
  });
  afterAll(async () => {
    await db.delete(organizations).where(eq(organizations.id, ORG));
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    await db.delete(organizations).where(eq(organizations.id, ORG));
    await db.insert(organizations).values({ id: ORG, name: "Bank sync test" });
    listZohoStatementAccounts.mockResolvedValue([
      { account_id: "acc1", account_name: "HDFC Current", account_type: "bank", balance: 642300 },
    ]);
    listZohoBankTransactions.mockImplementation(async () => lines);
    lines = [
      line("t1", {
        amount: 120000,
        debit_or_credit: "debit",
        transaction_type: "customer_payment",
        status: "matched",
        payee: "Acme Labs",
      }),
      line("t2", { amount: 5000, debit_or_credit: "credit", status: "uncategorized" }),
      line("t3", {
        amount: 25000,
        debit_or_credit: "credit",
        transaction_type: "expense",
        status: "categorized",
        offset_account_name: "Salaries",
      }),
    ];
  });

  const rowsFor = () => db.select().from(bankTransactions).where(eq(bankTransactions.orgId, ORG));

  it("copies the statement and works out the P&L from it", async () => {
    const result = await syncBankTransactions(ORG, conn, RANGE, NOW);
    expect(result).toMatchObject({ accounts: 1, saved: 3, removed: 0 });
    expect(listZohoBankTransactions).toHaveBeenCalledWith(conn, "acc1", RANGE);

    const pnl = await getBankPnL(ORG, RANGE);
    expect(pnl).toMatchObject({ moneyIn: 120000, moneyOut: 30000, net: 90000 });
    expect(pnl.unsorted.count).toBe(1);

    const state = await getBankSyncState(ORG);
    expect(state).toMatchObject({
      syncedFrom: RANGE.from,
      syncedTo: RANGE.to,
      balances: [{ accountId: "acc1", name: "HDFC Current", balance: 642300 }],
    });
  });

  it("mirrors Zoho on the next run: updates, removes, never doubles", async () => {
    await syncBankTransactions(ORG, conn, RANGE, NOW);

    // The client categorised t2 in Zoho, and t3 was deleted there.
    lines = [
      lines[0],
      {
        ...lines[1],
        status: "categorized",
        transaction_type: "expense",
        offset_account_name: "Rent",
      },
    ];
    const result = await syncBankTransactions(ORG, conn, RANGE, NOW);
    expect(result).toMatchObject({ saved: 2, removed: 1 });

    const rows = await rowsFor();
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.zohoTransactionId === "t2")).toMatchObject({
      zohoStatus: "categorized",
      category: "Rent",
    });
    const pnl = await getBankPnL(ORG, RANGE);
    expect(pnl.outByCategory).toEqual([{ name: "Rent", amount: 5000, count: 1 }]);
  });

  it("leaves dates outside the synced range alone", async () => {
    lines = [
      line("old", { date: "2026-11-15", debit_or_credit: "credit", status: "uncategorized" }),
    ];
    await syncBankTransactions(ORG, conn, { from: "2026-11-01", to: "2026-11-30" }, NOW);
    lines = [];
    await syncBankTransactions(ORG, conn, RANGE, NOW);
    expect((await rowsFor()).map((r) => r.zohoTransactionId)).toEqual(["old"]);
  });

  it("reads Zoho again only when the copy is old, or doesn't reach far enough back", async () => {
    await ensureBankData(ORG, conn, "2026-12-01", NOW);
    expect(listZohoBankTransactions).toHaveBeenCalledTimes(1);
    const first = listZohoBankTransactions.mock.calls[0][2];
    expect(first).toEqual({ from: "2026-04-01", to: "2026-12-11" });

    // An hour later the copy is fresh: no Zoho calls.
    await ensureBankData(ORG, conn, "2026-12-01", new Date(NOW.getTime() + 3_600_000));
    expect(listZohoBankTransactions).toHaveBeenCalledTimes(1);

    // Last year's dates: fetch only the missing stretch.
    await ensureBankData(ORG, conn, "2026-01-01", new Date(NOW.getTime() + 3_600_000));
    expect(listZohoBankTransactions).toHaveBeenCalledTimes(2);
    expect(listZohoBankTransactions.mock.calls[1][2]).toEqual({
      from: "2026-01-01",
      to: "2026-03-31",
    });
    expect((await getBankSyncState(ORG))?.syncedFrom).toBe("2026-01-01");

    // Seven hours on, the recent stretch is read again.
    await ensureBankData(ORG, conn, "2026-12-01", new Date(NOW.getTime() + 7 * 3_600_000));
    expect(listZohoBankTransactions).toHaveBeenCalledTimes(3);
    expect(listZohoBankTransactions.mock.calls[2][2]).toEqual({
      from: "2026-04-01",
      to: "2026-12-11",
    });
  });
});
