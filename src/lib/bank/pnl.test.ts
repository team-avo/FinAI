import { describe, expect, it } from "vitest";
import { type BankTxForPnL, computeBankPnL } from "./pnl";

const tx = (
  t: Partial<BankTxForPnL> & Pick<BankTxForPnL, "amount" | "direction">,
): BankTxForPnL => ({
  zohoStatus: "categorized",
  transactionType: null,
  category: null,
  payee: null,
  ...t,
});

describe("computeBankPnL", () => {
  it("adds up money in by client and money out by category", () => {
    const pnl = computeBankPnL([
      tx({
        amount: "120000.00",
        direction: "in",
        transactionType: "customer_payment",
        payee: "Acme Labs",
      }),
      tx({
        amount: "30000",
        direction: "in",
        transactionType: "customer_payment",
        payee: "Acme Labs",
      }),
      tx({ amount: "5000", direction: "in", transactionType: "deposit", category: "Other Income" }),
      tx({ amount: "25000", direction: "out", transactionType: "expense", category: "Salaries" }),
      tx({ amount: "8200.50", direction: "out", transactionType: "expense", category: "Software" }),
      tx({ amount: "1000", direction: "out", transactionType: "vendor_payment", payee: "Dell" }),
    ]);

    expect(pnl.moneyIn).toBe(155000);
    expect(pnl.moneyOut).toBe(34200.5);
    expect(pnl.net).toBe(120799.5);
    expect(pnl.count).toBe(6);
    expect(pnl.inBySource).toEqual([
      { name: "Acme Labs", amount: 150000, count: 2 },
      { name: "Other Income", amount: 5000, count: 1 },
    ]);
    expect(pnl.outByCategory).toEqual([
      { name: "Salaries", amount: 25000, count: 1 },
      { name: "Software", amount: 8200.5, count: 1 },
      { name: "Bills paid", amount: 1000, count: 1 },
    ]);
  });

  it("lists uncategorised money out as Unsorted, and says how many there are", () => {
    const pnl = computeBankPnL([
      tx({ amount: "4000", direction: "out", zohoStatus: "uncategorized", category: "Ignored" }),
      tx({ amount: "1000", direction: "out", zohoStatus: "uncategorized", payee: "AWS" }),
      tx({ amount: "700", direction: "in", zohoStatus: "uncategorized", payee: "NEFT ACME" }),
      tx({ amount: "300", direction: "in", zohoStatus: "uncategorized" }),
    ]);
    expect(pnl.outByCategory).toEqual([{ name: "Unsorted", amount: 5000, count: 2 }]);
    // Money in is listed by who paid, which the bank statement already says.
    expect(pnl.inBySource).toEqual([
      { name: "NEFT ACME", amount: 700, count: 1 },
      { name: "Unsorted", amount: 300, count: 1 },
    ]);
    expect(pnl.unsorted).toEqual({ count: 4, moneyIn: 1000, moneyOut: 5000 });
  });

  it("lists lines left to see to in Zoho under who paid, apart from the unsorted ones", () => {
    const pnl = computeBankPnL([
      tx({
        amount: "75000",
        direction: "in",
        zohoStatus: "uncategorized",
        label: "Acme Labs Pvt Ltd",
      }),
      tx({ amount: "30000", direction: "in", zohoStatus: "uncategorized", label: "Acme Labs" }),
      tx({ amount: "9000", direction: "out", zohoStatus: "uncategorized", label: "Bills paid" }),
      tx({ amount: "1499", direction: "in", zohoStatus: "uncategorized", label: "Refunds" }),
      tx({ amount: "60000", direction: "out", zohoStatus: "uncategorized" }),
    ]);
    // The same client written two ways is one line, under the fuller name.
    expect(pnl.inBySource).toEqual([
      { name: "Acme Labs Pvt Ltd", amount: 105000, count: 2 },
      { name: "Refunds", amount: 1499, count: 1 },
    ]);
    expect(pnl.outByCategory).toEqual([
      { name: "Unsorted", amount: 60000, count: 1 },
      { name: "Bills paid", amount: 9000, count: 1 },
    ]);
    expect(pnl.toMatch).toMatchObject({ count: 4, moneyIn: 106499, moneyOut: 9000 });
    expect(pnl.toMatch.lines.map((l) => [l.name, l.amount, l.direction])).toEqual([
      ["Acme Labs Pvt Ltd", 75000, "in"],
      ["Acme Labs", 30000, "in"],
      ["Bills paid", 9000, "out"],
      ["Refunds", 1499, "in"],
    ]);
    expect(pnl.unsorted).toEqual({ count: 1, moneyIn: 0, moneyOut: 60000 });
  });

  it("leaves out transfers, owner money and excluded lines", () => {
    const pnl = computeBankPnL([
      tx({ amount: "50000", direction: "out", transactionType: "transfer_fund" }),
      tx({ amount: "20000", direction: "in", transactionType: "owner_contribution" }),
      tx({ amount: "999", direction: "out", zohoStatus: "excluded", category: "Duplicate" }),
      tx({ amount: "100", direction: "out", transactionType: "expense", category: "Bank Fees" }),
    ]);
    expect(pnl.moneyIn).toBe(0);
    expect(pnl.moneyOut).toBe(100);
    expect(pnl.notCounted).toEqual({ count: 2, amount: 70000 });
    expect(pnl.count).toBe(1);
  });

  it("keeps totals exact to the paisa", () => {
    const pnl = computeBankPnL(
      Array.from({ length: 10 }, () => tx({ amount: "0.10", direction: "out", category: "Fees" })),
    );
    expect(pnl.moneyOut).toBe(1);
  });

  it("reports nothing for no transactions", () => {
    expect(computeBankPnL([])).toMatchObject({ moneyIn: 0, moneyOut: 0, net: 0, count: 0 });
  });
});
