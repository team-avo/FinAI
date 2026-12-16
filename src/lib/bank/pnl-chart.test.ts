import { describe, expect, it } from "vitest";
import { computeBankPnL } from "./pnl";
import { chartRows, keptLine, renderBankPnLChart, withColors } from "./pnl-chart";

describe("chartRows", () => {
  it("keeps the biggest categories, folds the rest, and gives each one's share", () => {
    const rows = chartRows(
      [
        { name: "Rent", amount: 500, count: 1 },
        { name: "Unsorted", amount: 300, count: 2 },
        { name: "Travel", amount: 100, count: 1 },
        { name: "Food", amount: 60, count: 3 },
        { name: "Phone", amount: 40, count: 1 },
      ],
      3,
    );
    expect(rows).toEqual([
      { name: "Rent", amount: 500, share: 50, unsorted: false, other: false },
      {
        name: "Unsorted (not categorised yet)",
        amount: 300,
        share: 30,
        unsorted: true,
        other: false,
      },
      { name: "Everything else (3)", amount: 200, share: 20, unsorted: false, other: true },
    ]);
  });

  it("shows every line when they fit, and nothing when there's no money", () => {
    expect(chartRows([{ name: "Rent", amount: 10, count: 1 }], 3)).toHaveLength(1);
    expect(chartRows([], 3)).toEqual([]);
  });
});

describe("withColors", () => {
  it("gives categories the colours in order, and unsorted and everything else grey", () => {
    const rows = withColors(
      chartRows(
        [
          { name: "Rent", amount: 500, count: 1 },
          { name: "Unsorted", amount: 300, count: 2 },
          { name: "Travel", amount: 100, count: 1 },
          { name: "Food", amount: 60, count: 3 },
          { name: "Phone", amount: 40, count: 1 },
        ],
        4,
      ),
    );
    expect(rows.map((r) => r.color)).toEqual(["#8B3DFF", "#A59DB8", "#F47230", "#D9D3E5"]);
  });
});

describe("keptLine", () => {
  it("says how much of the money in was kept, or how much more went out", () => {
    expect(keptLine({ moneyIn: 410000, net: 94100 })).toBe(
      "You kept 23% of the money that came in.",
    );
    expect(keptLine({ moneyIn: 100000, net: 500 })).toBe(
      "You kept less than 1% of the money that came in.",
    );
    expect(keptLine({ moneyIn: 85000, net: -69765.23 })).toBe(
      "₹69,765.23 more went out than came in.",
    );
    expect(keptLine({ moneyIn: 0, net: 0 })).toBe("No money came in or went out.");
  });
});

describe("renderBankPnLChart", () => {
  it("draws a PNG", async () => {
    const pnl = computeBankPnL([
      {
        amount: "26765.23",
        direction: "out",
        zohoStatus: "categorized",
        transactionType: "expense",
        category: "Travel Expense",
        payee: null,
      },
      {
        amount: "75000",
        direction: "in",
        zohoStatus: "uncategorized",
        transactionType: null,
        category: null,
        payee: null,
        label: "Acme Labs",
      },
    ]);
    const png = await renderBankPnLChart({ pnl, periodLabel: "18 Oct–16 Nov 2026" });
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.length).toBeGreaterThan(5_000);
  }, 30_000);
});
