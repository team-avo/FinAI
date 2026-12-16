import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import {
  bankCategoryRules,
  bankLineCategories,
  organizations,
  type ZohoConnection,
} from "@/lib/db/schema";
import type { ZohoBankTransaction, ZohoCategorisation, ZohoChartAccount } from "@/lib/zoho/bank";
import { ZohoApiError } from "@/lib/zoho/client";

const listZohoStatementAccounts = vi.hoisted(() => vi.fn());
const listZohoBankTransactions = vi.hoisted(() => vi.fn());
const listZohoChartOfAccounts = vi.hoisted(() => vi.fn());
const categoriseZohoBankLine = vi.hoisted(() => vi.fn());
vi.mock("@/lib/zoho/bank", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/zoho/bank")>()),
  listZohoStatementAccounts,
  listZohoBankTransactions,
  listZohoChartOfAccounts,
  categoriseZohoBankLine,
}));

import {
  changeCategories,
  describeBatch,
  loadBatch,
  recordCategories,
  suggestCategories,
} from "./categorise";
import { getBankPnL } from "./pnl";
import { syncBankTransactions } from "./sync";

/**
 * Sorting bank lines into categories against a real Postgres, with Zoho
 * replaced by an in-memory account that files lines the way Zoho does (a
 * filed line comes back under a new id). Runs locally; skipped in CI.
 */
const ORG = "categorise-test";
const SENDER = "919800000001";
const conn = { id: "conn-test", orgId: ORG } as ZohoConnection;
const NOW = new Date("2026-12-14T04:00:00Z");
const NOV = { from: "2026-11-01", to: "2026-11-30" };

const HDFC = { account_id: "b1", account_name: "HDFC Current", account_type: "bank", balance: 0 };
const chart: ZohoChartAccount[] = [
  { account_id: "e1", account_name: "Meals and Entertainment", account_type: "expense" },
  { account_id: "e2", account_name: "IT and Internet Expenses", account_type: "expense" },
  { account_id: "e3", account_name: "Rent Expense", account_type: "expense" },
  { account_id: "i1", account_name: "General Income", account_type: "income" },
  { account_id: "q1", account_name: "Drawings", account_type: "equity" },
  { account_id: "b1", account_name: "HDFC Current", account_type: "bank" },
];
const accountName = (id: string) => chart.find((a) => a.account_id === id)?.account_name;

let zoho: ZohoBankTransaction[] = [];
let refuse = new Set<string>();

const line = (
  id: string,
  date: string,
  direction: "in" | "out",
  amount: number,
  description: string,
): ZohoBankTransaction => ({
  transaction_id: id,
  date,
  amount,
  account_id: "b1",
  status: "uncategorized",
  // From the books' side: a debit puts money into the bank.
  debit_or_credit: direction === "in" ? "debit" : "credit",
  description,
});

/** Claude's reading, by narration. Deliberately wrong about Swiggy. */
const sort = vi.fn(async (lines: { description: string | null }[], offset: number) =>
  lines.map((l, i) => {
    const d = l.description ?? "";
    const n = offset + i + 1;
    if (/SWIGGY/.test(d)) {
      return {
        n,
        counterparty: "Swiggy",
        kind: "expense" as const,
        category: "IT and Internet Expenses",
        sure: true,
      };
    }
    if (/ACME/.test(d)) {
      return {
        n,
        counterparty: "Acme Labs Pvt Ltd",
        kind: "other_income" as const,
        category: "General Income",
        sure: true,
      };
    }
    if (/RENT/.test(d)) {
      return {
        n,
        counterparty: "Sharma Estates",
        kind: "expense" as const,
        category: "Rent Expense",
        sure: true,
      };
    }
    return { n, counterparty: "GST", kind: "unknown" as const, category: null, sure: false };
  }),
);

describe.skipIf(!process.env.DATABASE_URL)("sorting bank lines into categories", () => {
  afterAll(async () => {
    await db.delete(organizations).where(eq(organizations.id, ORG));
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    await db.delete(organizations).where(eq(organizations.id, ORG));
    await db.insert(organizations).values({ id: ORG, name: "Categorise test" });
    refuse = new Set();
    zoho = [
      line("z1", "2026-11-01", "out", 850, "UPI-SWIGGY-swiggy@icici-TEAM LUNCH"),
      line("z2", "2026-11-03", "in", 75000, "NEFT CR-ICIC0000001-ACME LABS PVT LTD-INV 0007"),
      line("z3", "2026-11-05", "out", 18000, "GST PMT CHALLAN 1234"),
      line("z4", "2026-11-07", "out", 45000, "RENT NOV SHARMA ESTATES"),
    ];
    listZohoStatementAccounts.mockResolvedValue([HDFC]);
    listZohoBankTransactions.mockImplementation(async () => zoho);
    listZohoChartOfAccounts.mockResolvedValue(chart);
    categoriseZohoBankLine.mockImplementation(
      async (_c, l: { transactionId: string }, as: ZohoCategorisation) => {
        if (refuse.has(l.transactionId)) {
          throw new ZohoApiError(
            "POST",
            "/categorize",
            400,
            '{"code":1,"message":"Date is in a locked period."}',
          );
        }
        const i = zoho.findIndex((t) => t.transaction_id === l.transactionId);
        if (i < 0 || zoho[i].status !== "uncategorized") {
          throw new ZohoApiError(
            "POST",
            "/categorize",
            400,
            '{"code":108005,"message":"Not found."}',
          );
        }
        const other =
          as.kind === "expense"
            ? as.expenseAccountId
            : as.fromAccountId === "b1"
              ? as.toAccountId
              : as.fromAccountId;
        zoho[i] = {
          ...zoho[i],
          transaction_id: `c-${l.transactionId}`,
          status: "categorized",
          transaction_type: as.kind === "expense" ? "expense" : as.transactionType,
          offset_account_name: accountName(other),
        };
      },
    );
    await syncBankTransactions(ORG, conn, NOV, NOW);
  });

  const suggest = () =>
    suggestCategories({ orgId: ORG, conn, range: NOV, accountId: "b1", now: NOW, sort });

  it("suggests, takes corrections in chat, records on OK, and the P&L shows the categories", async () => {
    const suggested = await suggest();
    expect(suggested.kind).toBe("suggested");
    if (suggested.kind !== "suggested") return;
    expect(suggested.lines.map((l) => [l.lineNo, l.counterparty, l.kind, l.categoryName])).toEqual([
      [1, "Swiggy", "expense", "IT and Internet Expenses"],
      [2, "Acme Labs Pvt Ltd", "other_income", "General Income"],
      [3, "GST", "unknown", null],
      [4, "Sharma Estates", "expense", "Rent Expense"],
    ]);
    expect(categoriseZohoBankLine).not.toHaveBeenCalled();

    // "Swiggy is meals" and "Acme is a client".
    expect(
      await changeCategories({
        orgId: ORG,
        conn,
        counterparty: "swiggy",
        category: "Meals",
        remember: true,
        sender: SENDER,
      }),
    ).toMatchObject({ kind: "changed", changed: 1 });
    expect(
      await changeCategories({
        orgId: ORG,
        conn,
        lineNumbers: [2],
        kind: "client_payment",
        remember: true,
        sender: SENDER,
      }),
    ).toMatchObject({ kind: "changed", changed: 1 });

    const outcome = await recordCategories({ orgId: ORG, conn, sender: SENDER, now: NOW });
    expect(outcome).toMatchObject({ recorded: 2, left: 1, notSure: 1, failed: [], remaining: 0 });
    expect(categoriseZohoBankLine).toHaveBeenCalledTimes(2);
    expect(categoriseZohoBankLine).toHaveBeenCalledWith(
      conn,
      expect.objectContaining({
        transactionId: "z1",
        bankAccountId: "b1",
        amount: 850,
        date: "2026-11-01",
      }),
      { kind: "expense", expenseAccountId: "e1" },
    );

    const pnl = await getBankPnL(ORG, NOV);
    expect(pnl).toMatchObject({
      moneyIn: 75000,
      moneyOut: 63850,
      inBySource: [{ name: "Acme Labs Pvt Ltd", amount: 75000, count: 1 }],
      outByCategory: [
        { name: "Rent Expense", amount: 45000, count: 1 },
        { name: "Unsorted", amount: 18000, count: 1 },
        { name: "Meals and Entertainment", amount: 850, count: 1 },
      ],
      unsorted: { count: 1, moneyOut: 18000 },
      toMatch: { count: 1, moneyIn: 75000 },
    });
    // That came from FinAI's own copy, not a re-read of Zoho, whose lists can
    // lag behind a filing. The next sync swaps in Zoho's new ids, and the P&L
    // stays the same.
    expect(listZohoBankTransactions).toHaveBeenCalledTimes(1);
    await syncBankTransactions(ORG, conn, NOV, NOW);
    expect(await getBankPnL(ORG, NOV)).toEqual(pnl);
    // One account's P&L covers only its lines.
    expect(await getBankPnL(ORG, NOV, "b1")).toEqual(pnl);
    expect((await getBankPnL(ORG, NOV, "some-other-account")).count).toBe(0);

    const rules = await db.select().from(bankCategoryRules).where(eq(bankCategoryRules.orgId, ORG));
    expect(rules.map((r) => [r.counterparty, r.direction, r.kind, r.categoryName]).sort()).toEqual([
      ["acme labs", "in", "client_payment", null],
      ["sharma estates", "out", "expense", "Rent Expense"],
      ["swiggy", "out", "expense", "Meals and Entertainment"],
    ]);
  });

  it("files the next statement the way the user confirmed, without asking again", async () => {
    await suggest();
    await changeCategories({
      orgId: ORG,
      conn,
      counterparty: "Swiggy",
      category: "Meals and Entertainment",
      remember: true,
    });
    await changeCategories({
      orgId: ORG,
      conn,
      counterparty: "Acme",
      kind: "client_payment",
      remember: true,
    });
    await recordCategories({ orgId: ORG, conn, now: NOW });

    zoho.push(
      line("z5", "2026-11-20", "out", 400, "UPI-SWIGGY-swiggy@icici-DINNER"),
      line("z6", "2026-11-21", "in", 50000, "NEFT CR-ACME LABS PRIVATE LIMITED"),
    );
    await syncBankTransactions(ORG, conn, NOV, NOW);
    const next = await suggest();
    if (next.kind !== "suggested") throw new Error("expected suggestions");
    // The first Acme payment was left to match in Zoho, so it isn't asked about again.
    expect(next.lines.map((l) => [l.counterparty, l.kind, l.categoryName, l.source])).toEqual([
      ["GST", "unknown", null, "ai"],
      ["Swiggy", "expense", "Meals and Entertainment", "rule"],
      ["Acme Labs Pvt Ltd", "client_payment", null, "rule"],
    ]);
    expect(describeBatch(next.lines)).toContain("as you filed it before");
  });

  it("keeps what the user said in chat when the lines are sorted again", async () => {
    await suggest();
    // Filed by line number only, so there's no saved rule to fall back on.
    await changeCategories({
      orgId: ORG,
      conn,
      lineNumbers: [3],
      category: "Rent Expense",
      remember: false,
    });
    const again = await suggest();
    if (again.kind !== "suggested") throw new Error("expected suggestions");
    expect(again.lines.find((l) => l.zohoTransactionId === "z3")).toMatchObject({
      kind: "expense",
      categoryName: "Rent Expense",
      source: "user",
    });
    // Only the other lines went back to Claude.
    const sent = (sort.mock.calls.at(-1)?.[0] ?? []).map((l) => l.description);
    expect(sent).not.toContain("GST PMT CHALLAN 1234");
    expect(sent.length).toBeGreaterThan(0);
  });

  it("records each line once, keeps Zoho's refusals to show, and never re-files a recorded line", async () => {
    await suggest();
    refuse.add("z4");
    const [a, b] = await Promise.all([
      recordCategories({ orgId: ORG, conn, now: NOW }),
      recordCategories({ orgId: ORG, conn, now: NOW }),
    ]);
    // Swiggy and Acme (as other income) are each recorded exactly once; the
    // rent, which Zoho refuses, may be tried by both.
    const tried = categoriseZohoBankLine.mock.calls.map((c) => c[1].transactionId);
    expect(tried.filter((id) => id === "z1")).toHaveLength(1);
    expect(tried.filter((id) => id === "z2")).toHaveLength(1);
    expect((a?.recorded ?? 0) + (b?.recorded ?? 0)).toBe(2);
    const failed = [...(a?.failed ?? []), ...(b?.failed ?? [])];
    expect(failed.length).toBeGreaterThan(0);
    for (const f of failed) {
      expect(f).toEqual({
        lineNo: 4,
        counterparty: "Sharma Estates",
        reason: "Date is in a locked period.",
      });
    }

    const batch = await loadBatch(ORG);
    expect(describeBatch(batch)).toContain(
      "- line 4 (Sharma Estates): Date is in a locked period.",
    );
    expect(
      await changeCategories({
        orgId: ORG,
        conn,
        counterparty: "Swiggy",
        category: "Meals",
        remember: false,
      }),
    ).toEqual({ kind: "no_lines" });

    // Fixed in Zoho; recording again only tries the refused line.
    refuse.clear();
    categoriseZohoBankLine.mockClear();
    expect(await recordCategories({ orgId: ORG, conn, now: NOW })).toMatchObject({ recorded: 1 });
    expect(categoriseZohoBankLine).toHaveBeenCalledTimes(1);
  });

  it("turns down changes that don't fit, and names the accounts Zoho has", async () => {
    await suggest();
    expect(
      await changeCategories({
        orgId: ORG,
        conn,
        counterparty: "Acme",
        kind: "owner_drawings",
        category: "Drawings",
        remember: true,
      }),
    ).toEqual({ kind: "wrong_direction" });
    expect(
      await changeCategories({
        orgId: ORG,
        conn,
        counterparty: "Swiggy",
        category: "Staff welfare",
        remember: true,
      }),
    ).toMatchObject({
      kind: "unknown_category",
      options: expect.arrayContaining(["Meals and Entertainment"]),
    });
    expect(
      await db.select().from(bankCategoryRules).where(eq(bankCategoryRules.orgId, ORG)),
    ).toEqual([]);
    const [swiggy] = await db
      .select()
      .from(bankLineCategories)
      .where(
        and(eq(bankLineCategories.orgId, ORG), eq(bankLineCategories.zohoTransactionId, "z1")),
      );
    expect(swiggy).toMatchObject({ categoryName: "IT and Internet Expenses", source: "ai" });
  });

  it("stops before the time runs out and leaves the rest for next time", async () => {
    await suggest();
    const outcome = await recordCategories({ orgId: ORG, conn, budgetMs: -1, now: NOW });
    expect(outcome).toMatchObject({ recorded: 0, remaining: 3 });
    expect(categoriseZohoBankLine).not.toHaveBeenCalled();
    expect(await recordCategories({ orgId: ORG, conn, now: NOW })).toMatchObject({ recorded: 3 });
  });
});
