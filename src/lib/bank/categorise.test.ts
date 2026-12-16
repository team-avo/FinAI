import { describe, expect, it, vi } from "vitest";
import type { BankCategoryRule, BankLineCategory } from "@/lib/db/schema";
import type { ZohoChartAccount } from "@/lib/zoho/bank";
import {
  batchScope,
  counterpartyKey,
  describeBatch,
  findCategory,
  fromAccount,
  kindForAccount,
  type LineToSort,
  suggestFor,
  toCategoryOptions,
  toZohoCategorisation,
} from "./categorise";

const chart: ZohoChartAccount[] = [
  { account_id: "e1", account_name: "Meals and Entertainment", account_type: "expense" },
  { account_id: "e2", account_name: "IT and Internet Expenses", account_type: "expense" },
  { account_id: "e3", account_name: "Rent Expense", account_type: "expense" },
  { account_id: "e4", account_name: "Uncategorized", account_type: "expense" },
  { account_id: "e5", account_name: "Old Expense", account_type: "expense", is_active: false },
  { account_id: "c1", account_name: "Cost of Goods Sold", account_type: "cost_of_goods_sold" },
  { account_id: "i1", account_name: "Sales", account_type: "income" },
  { account_id: "i2", account_name: "Interest Income", account_type: "income" },
  { account_id: "i3", account_name: "General Income", account_type: "income" },
  { account_id: "q1", account_name: "Drawings", account_type: "equity" },
  { account_id: "q2", account_name: "Owner's Equity", account_type: "equity" },
  { account_id: "b1", account_name: "HDFC Current", account_type: "bank" },
  { account_id: "b2", account_name: "ICICI Savings", account_type: "bank" },
  { account_id: "k1", account_name: "HDFC Credit Card", account_type: "credit_card" },
  { account_id: "a1", account_name: "Accounts Receivable", account_type: "accounts_receivable" },
];
const options = toCategoryOptions(chart);

describe("toCategoryOptions", () => {
  it("groups the accounts lines can be filed under, leaving out Uncategorized", () => {
    expect(options.expense.map((a) => a.name)).toEqual([
      "Meals and Entertainment",
      "IT and Internet Expenses",
      "Rent Expense",
      "Cost of Goods Sold",
    ]);
    // Zoho keeps Sales for invoices and won't file bank lines under it.
    expect(options.income.map((a) => a.id)).toEqual(["i2", "i3"]);
    expect(options.equity.map((a) => a.id)).toEqual(["q1", "q2"]);
    expect(options.own.map((a) => a.id)).toEqual(["b1", "b2", "k1"]);
  });
});

describe("findCategory", () => {
  it("finds the account by name, for the kinds that take one", () => {
    expect(findCategory(options, "expense", "rent expense")?.id).toBe("e3");
    expect(findCategory(options, "expense", "Meals")?.id).toBe("e1");
    expect(findCategory(options, "expense", "Sales")).toBeNull();
    expect(findCategory(options, "client_payment", "Sales")).toBeNull();
  });

  it("never transfers a line to its own account", () => {
    expect(findCategory(options, "own_transfer", "HDFC Current", "b1")).toBeNull();
    expect(findCategory(options, "own_transfer", "ICICI Savings", "b1")?.id).toBe("b2");
  });
});

describe("counterpartyKey", () => {
  it("matches the same party however it's written", () => {
    expect(counterpartyKey("ACME LABS PVT. LTD.")).toBe(counterpartyKey("Acme Labs Pvt Ltd"));
    expect(counterpartyKey("Acme Labs Private Limited")).toBe("acme labs");
    expect(counterpartyKey("Swiggy")).toBe("swiggy");
  });
});

describe("kindForAccount", () => {
  const acc = (id: string) =>
    options.expense.concat(options.income, options.equity, options.own).find((a) => a.id === id)!;
  it("works out the kind from the account the user named", () => {
    expect(kindForAccount(acc("e1"), "out")).toBe("expense");
    expect(kindForAccount(acc("e1"), "in")).toBe("refund");
    expect(kindForAccount(acc("i2"), "in")).toBe("interest_income");
    expect(kindForAccount(acc("i3"), "in")).toBe("other_income");
    expect(kindForAccount(acc("i3"), "out")).toBeNull();
    expect(kindForAccount(acc("q1"), "out")).toBe("owner_drawings");
    expect(kindForAccount(acc("q2"), "in")).toBe("owner_contribution");
    expect(kindForAccount(acc("b2"), "out")).toBe("own_transfer");
  });
});

const line = (
  n: number,
  direction: "in" | "out",
  amount: number,
  description: string,
): LineToSort => ({
  zohoTransactionId: `z${n}`,
  zohoAccountId: "b1",
  date: `2026-11-${String(n).padStart(2, "0")}`,
  amount,
  direction,
  description,
  referenceNumber: null,
});

const rule = (
  counterparty: string,
  kind: string,
  categoryName: string | null,
): BankCategoryRule => ({
  id: "r",
  orgId: "o",
  counterparty,
  direction: "out",
  kind,
  categoryAccountId: null,
  categoryName,
  createdBy: null,
  createdAt: new Date(),
  updatedAt: new Date(),
});

describe("suggestFor", () => {
  const lines = [
    line(1, "out", 850, "UPI-SWIGGY-swiggy@icici-TEAM LUNCH"),
    line(2, "in", 75000, "NEFT CR-ICIC0000001-ACME LABS PVT LTD-INV 0007"),
    line(3, "out", 18000, "GST PMT CHALLAN"),
    line(4, "out", 7950.25, "ACH D- AWS INDIA-NOV"),
    line(5, "out", 20000, "UPI-RAVI KUMAR-SALARY"),
    line(6, "in", 500, "REVERSAL"),
    line(7, "out", 45000, "RENT NOV SHARMA ESTATES"),
  ];
  const sort = vi.fn(async () => [
    {
      n: 1,
      counterparty: "Swiggy",
      kind: "expense" as const,
      category: "IT and Internet Expenses",
      sure: true,
    },
    {
      n: 2,
      counterparty: "Acme Labs Pvt Ltd",
      kind: "client_payment" as const,
      category: null,
      sure: true,
    },
    { n: 3, counterparty: "GST", kind: "unknown" as const, category: null, sure: false },
    // Not an account Zoho has.
    { n: 4, counterparty: "AWS", kind: "expense" as const, category: "Software", sure: true },
    {
      n: 5,
      counterparty: "Ravi Kumar",
      kind: "expense" as const,
      category: "Rent Expense",
      sure: false,
    },
    // Money in can't be an expense.
    { n: 6, counterparty: "Bank", kind: "expense" as const, category: "Rent Expense", sure: true },
    {
      n: 7,
      counterparty: "Sharma Estates",
      kind: "expense" as const,
      category: "rent expense",
      sure: true,
    },
  ]);

  it("uses Claude's reading where it fits, a saved mapping over it, keeps guesses marked, and marks the rest unknown", async () => {
    const out = await suggestFor(
      lines,
      options,
      [rule("swiggy", "expense", "Meals and Entertainment")],
      sort,
    );
    expect(out.map((s) => [s.counterparty, s.kind, s.category?.name ?? null, s.source])).toEqual([
      ["Swiggy", "expense", "Meals and Entertainment", "rule"],
      ["Acme Labs Pvt Ltd", "client_payment", null, "ai"],
      ["GST", "unknown", null, "ai"],
      ["AWS", "unknown", null, "ai"],
      // Claude wasn't sure, so it's shown as a guess for the user to check.
      ["Ravi Kumar", "expense", "Rent Expense", "guess"],
      ["Bank", "unknown", null, "ai"],
      ["Sharma Estates", "expense", "Rent Expense", "ai"],
    ]);
  });

  it("ignores a saved mapping whose account is gone", async () => {
    const out = await suggestFor(
      lines.slice(0, 1),
      options,
      [rule("swiggy", "expense", "Staff Welfare")],
      sort,
    );
    expect(out[0]).toMatchObject({ source: "ai", category: { name: "IT and Internet Expenses" } });
  });
});

describe("batchScope", () => {
  it("covers the batch's dates, and its account when every line is from one", () => {
    expect(
      batchScope([
        { date: "2026-11-16", zohoAccountId: "c1" },
        { date: "2026-10-18", zohoAccountId: "c1" },
      ]),
    ).toEqual({ range: { from: "2026-10-18", to: "2026-11-16" }, accountId: "c1" });
    expect(
      batchScope([
        { date: "2026-11-01", zohoAccountId: "c1" },
        { date: "2026-11-02", zohoAccountId: "b1" },
      ]),
    ).toEqual({ range: { from: "2026-11-01", to: "2026-11-02" }, accountId: undefined });
    expect(batchScope([])).toBeNull();
  });
});

describe("fromAccount", () => {
  const own = {
    expense: [],
    income: [],
    equity: [],
    own: [
      { id: "b1", name: "HDFC Current", type: "bank" },
      { id: "c1", name: "HDFC Diners", type: "credit_card" },
    ],
  };
  it("tells Claude which account a statement is from, and what a card's money in usually is", () => {
    expect(fromAccount([{ zohoAccountId: "b1" }], own)).toContain(
      "These lines are all from HDFC Current. For own_transfer, name the other account",
    );
    const card = fromAccount([{ zohoAccountId: "c1" }, { zohoAccountId: "c1" }], own);
    expect(card).toContain("HDFC Diners, a credit card");
    expect(card).toContain("its bill being paid from one of the bank accounts");
  });
  it("says nothing when the lines are from several accounts", () => {
    expect(fromAccount([{ zohoAccountId: "b1" }, { zohoAccountId: "c1" }], own)).toBe("");
  });
});

describe("toZohoCategorisation", () => {
  const at = (kind: string, direction: "in" | "out") => ({
    kind,
    direction,
    zohoAccountId: "bank",
    categoryAccountId: "acct",
  });
  it("files each kind the way Zoho expects, with the bank on the right side", () => {
    expect(toZohoCategorisation(at("expense", "out"))).toEqual({
      kind: "expense",
      expenseAccountId: "acct",
    });
    const into = { fromAccountId: "acct", toAccountId: "bank" };
    const outOf = { fromAccountId: "bank", toAccountId: "acct" };
    expect(toZohoCategorisation(at("other_income", "in"))).toMatchObject({
      transactionType: "other_income",
      ...into,
    });
    expect(toZohoCategorisation(at("interest_income", "in"))).toMatchObject({
      transactionType: "interest_income",
      ...into,
    });
    expect(toZohoCategorisation(at("owner_contribution", "in"))).toMatchObject({
      transactionType: "owner_contribution",
      ...into,
    });
    expect(toZohoCategorisation(at("owner_drawings", "out"))).toMatchObject({
      transactionType: "owner_drawings",
      ...outOf,
    });
    expect(toZohoCategorisation(at("own_transfer", "in"))).toMatchObject({
      transactionType: "transfer_fund",
      ...into,
    });
    expect(toZohoCategorisation(at("own_transfer", "out"))).toMatchObject({
      transactionType: "transfer_fund",
      ...outOf,
    });
    expect(toZohoCategorisation(at("own_transfer", "out"), "credit_card")).toMatchObject({
      transactionType: "card_payment",
      ...outOf,
    });
  });

  it("files nothing for lines left to see to in Zoho, or without a category", () => {
    expect(toZohoCategorisation(at("client_payment", "in"))).toBeNull();
    // Zoho India needs a refund's GST, so it isn't filed from Banking.
    expect(toZohoCategorisation(at("refund", "in"))).toBeNull();
    expect(toZohoCategorisation({ ...at("expense", "out"), categoryAccountId: null })).toBeNull();
  });
});

describe("describeBatch", () => {
  const row = (lineNo: number, patch: Partial<BankLineCategory>): BankLineCategory => ({
    id: `l${lineNo}`,
    orgId: "o",
    batchId: "b",
    lineNo,
    zohoTransactionId: `z${lineNo}`,
    zohoAccountId: "b1",
    date: `2026-11-${String(lineNo).padStart(2, "0")}`,
    amount: "100.00",
    direction: "out",
    description: "x",
    referenceNumber: null,
    counterparty: "x",
    kind: "expense",
    categoryAccountId: "e1",
    categoryName: "Meals and Entertainment",
    source: "ai",
    status: "suggested",
    error: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    recordedAt: null,
    ...patch,
  });

  it("adds up each category, names who's in it, and lists what FinAI isn't sure of", () => {
    const text = describeBatch([
      row(1, {
        direction: "in",
        amount: "75000.00",
        kind: "client_payment",
        counterparty: "Acme Labs",
        categoryAccountId: null,
        categoryName: null,
      }),
      row(2, { amount: "850.00", counterparty: "Swiggy", source: "rule" }),
      row(3, { amount: "1200.00", counterparty: "Swiggy" }),
      row(4, { amount: "45000.00", counterparty: "Sharma Estates", categoryName: "Rent Expense" }),
      row(5, {
        amount: "18000.00",
        kind: "unknown",
        counterparty: "GST",
        categoryName: null,
        description: "GST PMT CHALLAN",
      }),
      row(6, {
        amount: "10000.00",
        kind: "owner_drawings",
        counterparty: "Kartik",
        categoryName: "Drawings",
      }),
    ]);
    expect(text).toContain("6 uncategorised lines, 1–6 Nov 2026.");
    expect(text).toContain(
      "Money in ₹75,000, money out ₹75,050, of which expenses ₹47,050. ₹10,000 is transfers or owner money",
    );
    expect(text).toContain(
      "- Payments from clients (left to match with their invoices in Zoho): ₹75,000 (1): Acme Labs ₹75,000 (line 1)",
    );
    expect(text).toContain("- Rent Expense: ₹45,000 (1): Sharma Estates ₹45,000 (line 4)");
    expect(text).toContain(
      "- Meals and Entertainment: ₹2,050 (2): Swiggy ₹2,050 (lines 2, 3, as you filed it before)",
    );
    expect(text).toContain("- Owner took money out: Drawings: ₹10,000 (1)");
    expect(text).toContain("No account fits (1), ask the user what these are:");
    expect(text).toContain('- line 5: 5 Nov 2026, ₹18,000 out, "GST PMT CHALLAN" (GST)');
    expect(text).not.toContain("My guesses");
  });

  it("counts guesses in their category and lists each for the user to check", () => {
    const text = describeBatch([
      row(1, { amount: "649.00", counterparty: "Netflix" }),
      row(2, {
        amount: "1017.06",
        counterparty: "Gotemba Premium Outlets",
        categoryName: "Travel Expense",
        source: "guess",
      }),
      row(3, {
        amount: "1606.00",
        counterparty: "PVR",
        source: "guess",
      }),
    ]);
    expect(text).toContain(
      "- Meals and Entertainment: ₹2,255 (2): PVR ₹1,606 (line 3, my guess); Netflix ₹649 (line 1)",
    );
    expect(text).toContain(
      "My guesses (2), included above; show each with the category picked and ask if they look right:",
    );
    expect(text).toContain(
      "- line 2: 2 Nov 2026, ₹1,017.06 out, Gotemba Premium Outlets → Travel Expense",
    );
    expect(text).toContain("- line 3: 3 Nov 2026, ₹1,606 out, PVR → Meals and Entertainment");
    expect(text).not.toContain("No account fits");
  });
});
