import { describe, expect, it } from "vitest";
import { resolvePeriod } from "./periods";
import { computeBankPnL } from "./pnl";
import { accountLine, formatBankPnLReport, rupees } from "./report";

describe("rupees", () => {
  it("uses Indian grouping and drops .00", () => {
    expect(rupees(120000)).toBe("₹1,20,000");
    expect(rupees(8200.5)).toBe("₹8,200.50");
  });
});

describe("formatBankPnLReport", () => {
  const period = resolvePeriod("this_week", "2026-12-11");
  const pnl = computeBankPnL([
    {
      amount: "120000",
      direction: "in",
      zohoStatus: "matched",
      transactionType: "customer_payment",
      category: null,
      payee: "Acme Labs",
    },
    {
      amount: "25000",
      direction: "out",
      zohoStatus: "categorized",
      transactionType: "expense",
      category: "Salaries",
      payee: null,
    },
    {
      amount: "5000",
      direction: "out",
      zohoStatus: "uncategorized",
      transactionType: null,
      category: null,
      payee: null,
    },
  ]);
  const previous = computeBankPnL([
    {
      amount: "100000",
      direction: "in",
      zohoStatus: "matched",
      transactionType: "customer_payment",
      category: null,
      payee: "Acme Labs",
    },
  ]);

  it("gives the figures, the comparison and how fresh the data is", () => {
    const text = formatBankPnLReport({
      period,
      pnl,
      previous,
      balances: [{ accountId: "a", name: "HDFC Current", balance: 600000, bankBalance: 642300 }],
      syncedAt: new Date("2026-12-11T03:30:00Z"),
      latestTransaction: "2026-12-10",
    });
    expect(text).toContain("Period: This week (7–11 Dec 2026)");
    expect(text).toContain("Money in: ₹1,20,000\n- Acme Labs: ₹1,20,000 (1)");
    expect(text).toContain("Money out: ₹30,000\n- Salaries: ₹25,000 (1)\n- Unsorted: ₹5,000 (1)");
    expect(text).toContain("Net: profit of ₹90,000");
    expect(text).toContain("Compared with 30 Nov–4 Dec 2026");
    expect(text).toContain("Net change: −₹10,000");
    expect(text).toContain("Unsorted: 1 transaction isn't categorised in Zoho yet");
    expect(text).toContain("- HDFC Current: balance ₹6,42,300 as reported by the bank");
    expect(text).toContain("Newest bank transaction: 10 Dec 2026.");
    expect(text).toMatch(/last updated from Zoho 11 Dec 2026, 9:00\s?am/i);
  });

  it("says plainly when there were no transactions", () => {
    const text = formatBankPnLReport({
      period,
      pnl: computeBankPnL([]),
      balances: [],
      syncedAt: null,
      latestTransaction: null,
    });
    expect(text).toContain("No bank transactions in this period.");
    expect(text).not.toContain("Money in");
  });
});

describe("accountLine", () => {
  it("falls back to Zoho's book balance, and says why, when there's no feed", () => {
    expect(accountLine({ accountId: "a", name: "Sample Bank", balance: -68200.5 })).toBe(
      `- Sample Bank: balance in Zoho ${rupees(-68200.5)} (counts only categorised transactions; no bank feed on this account)`,
    );
  });

  it("tells the client what to do to keep the feed coming", () => {
    const line = accountLine({
      accountId: "a",
      name: "SBI Current",
      balance: 0,
      bankBalance: 50000,
      feedLastRefreshed: "2026-12-10 09:12 AM",
      needsOtp: true,
      consentDaysLeft: 3,
    });
    expect(line).toContain("feed last refreshed 2026-12-10 09:12 AM");
    expect(line).toContain("ACTION: the bank asks for an OTP each time");
    expect(line).toContain("consent for the feed runs out in 3 days");
    expect(accountLine({ accountId: "a", name: "X", balance: 0, consentExpired: true })).toContain(
      "consent for the feed has expired",
    );
  });
});
