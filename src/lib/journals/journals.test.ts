import { describe, expect, it } from "vitest";
import { type LedgerAccount, matchAccount, naturalBalance } from "./accounts";
import { checkJournalLines, totalsInPaise } from "./check";
import { showBalance } from "./drafts";
import { nextChildCode, zohoGroup } from "./ledger";

const acct = (
  name: string,
  group: LedgerAccount["group"] = "asset",
  code?: string,
): LedgerAccount => ({
  id: name.toLowerCase().replace(/\W+/g, "-"),
  name,
  group,
  code,
});

const chart = [
  acct("HDFC Bank", "asset", "1120"),
  acct("Petty Cash", "asset", "1130"),
  acct("Prepaid Expenses", "asset", "1600"),
  acct("Travel Expense", "expense"),
  acct("Local Conveyance", "expense"),
  acct("Rent Expense", "expense"),
  acct("Rent Payable", "liability"),
  acct("Owner's Capital", "equity"),
];

describe("matching an account named in the chat", () => {
  it("finds an exact name whatever the case or punctuation", () => {
    expect(matchAccount("hdfc bank", chart)).toEqual({ kind: "found", account: chart[0] });
    expect(matchAccount("Owners Capital", chart)).toMatchObject({
      kind: "found",
      account: { name: "Owner's Capital" },
    });
  });

  it("finds an account by its code", () => {
    expect(matchAccount("1600", chart)).toMatchObject({
      kind: "found",
      account: { name: "Prepaid Expenses" },
    });
  });

  it("finds the one account whose name holds the whole query", () => {
    expect(matchAccount("Conveyance", chart)).toMatchObject({
      kind: "found",
      account: { name: "Local Conveyance" },
    });
  });

  it("asks which one when several accounts hold the query", () => {
    const m = matchAccount("Rent", chart);
    expect(m.kind).toBe("ambiguous");
    expect(m.kind === "ambiguous" && m.options.map((o) => o.name)).toEqual([
      "Rent Expense",
      "Rent Payable",
    ]);
  });

  it("never picks a near miss itself, but suggests it", () => {
    const m = matchAccount("Rapido Wallet", chart);
    expect(m).toEqual({ kind: "missing", suggestions: [] });
    const travel = matchAccount("Travel and conveyance", chart);
    expect(travel.kind).toBe("missing");
    expect(travel.kind === "missing" && travel.suggestions.map((s) => s.name)).toEqual([
      "Local Conveyance",
      "Travel Expense",
    ]);
  });
});

describe("checking a journal entry", () => {
  const ok = [
    { account: "Rapido Wallet", debit: 5000 },
    { account: "HDFC Bank", credit: 5000 },
  ];

  it("passes a balanced entry", () => {
    expect(checkJournalLines(ok)).toEqual([]);
    expect(
      checkJournalLines([
        ...ok,
        { account: "Local Conveyance", debit: 1000 },
        { account: "Rapido Wallet", credit: 1000 },
      ]),
    ).toEqual([]);
  });

  it("compares in paise, so 0.1 + 0.2 still balances 0.3", () => {
    const lines = [
      { account: "A", debit: 0.1 },
      { account: "B", debit: 0.2 },
      { account: "C", credit: 0.3 },
    ];
    expect(checkJournalLines(lines)).toEqual([]);
    expect(totalsInPaise(lines)).toEqual({ debit: 30, credit: 30 });
  });

  it("names what's wrong", () => {
    expect(
      checkJournalLines([
        { account: "A", debit: 100 },
        { account: "B", credit: 90 },
      ]),
    ).toEqual(["Debits (₹100.00) and credits (₹90.00) don't match."]);
    expect(
      checkJournalLines([
        { account: "A", debit: 100, credit: 100 },
        { account: "B", credit: 100 },
      ]),
    ).toContain("Line 1 (A) must have either a debit or a credit above zero, not both or neither.");
    expect(
      checkJournalLines([
        { account: "A", debit: -5 },
        { account: "B", credit: 5 },
      ])[0],
    ).toMatch(/negative/);
    expect(checkJournalLines([{ account: "A", debit: 5 }])).toContain(
      "A journal entry needs at least two lines.",
    );
    expect(
      checkJournalLines([
        { account: "A", debit: 5 },
        { account: "B", debit: 5 },
      ]),
    ).toContain("A journal entry needs at least one debit and one credit.");
  });
});

describe("balances", () => {
  it("shows an asset below zero with a minus, and drawings as a debit balance", () => {
    expect(showBalance("asset", 4000)).toBe("₹4,000.00");
    expect(showBalance("asset", -500)).toBe("−₹500.00");
    expect(showBalance("equity", -20000)).toBe("₹20,000.00 Dr");
  });

  it("reads assets by their debits and liabilities by their credits", () => {
    expect(naturalBalance("asset", 4000)).toBe(4000);
    expect(naturalBalance("liability", -25000)).toBe(25000);
    expect(naturalBalance("equity", 0)).toBe(0);
  });
});

describe("opening an account in FinAI's chart", () => {
  it("takes the first free code under its parent", () => {
    expect(nextChildCode("1600", new Set(["1600"]))).toBe("1601");
    expect(nextChildCode("1900", new Set(["1900", "1901", "1910"]))).toBe("1902");
  });
});

describe("Zoho account types", () => {
  it("sorts Zoho's types into the five groups", () => {
    expect(zohoGroup("other_current_asset")).toBe("asset");
    expect(zohoGroup("credit_card")).toBe("liability");
    expect(zohoGroup("cost_of_goods_sold")).toBe("expense");
    expect(zohoGroup("other_income")).toBe("income");
    expect(zohoGroup("some_new_liability_type")).toBe("liability");
  });
});
