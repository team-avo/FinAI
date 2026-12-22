import { describe, expect, it } from "vitest";
import { describeLimit, limitLabel, needsApproval, parseLimit, rupees } from "./approval-limit";

describe("needsApproval", () => {
  it("asks for a yes at or over the limit, not under it", () => {
    expect(needsApproval(4999, 5000)).toBe(false);
    expect(needsApproval(5000, 5000)).toBe(true);
    expect(needsApproval(12400, 5000)).toBe(true);
  });

  it("asks about every bill when the limit is 0, and when the total is unknown", () => {
    expect(needsApproval(1, 0)).toBe(true);
    expect(needsApproval(null, 50000)).toBe(true);
    expect(needsApproval(Number.NaN, 50000)).toBe(true);
  });
});

describe("parseLimit", () => {
  it.each([
    ["15000", 15000],
    ["₹15,000", 15000],
    ["rs. 15000", 15000],
    ["15k", 15000],
    ["1.5 lakh", 150000],
    ["2 lakhs", 200000],
    ["all", 0],
    ["every bill", 0],
    ["0", 0],
  ])("reads %s as %i", (input, expected) => {
    expect(parseLimit(input)).toBe(expected);
  });

  it("refuses what isn't an amount, and amounts too big to mean anything", () => {
    expect(parseLimit("fifteen")).toBeNull();
    expect(parseLimit("-500")).toBeNull();
    expect(parseLimit("5 crore")).toBeNull();
    expect(parseLimit("20000000")).toBeNull();
  });
});

describe("wording", () => {
  it("says what the limit does", () => {
    expect(rupees(15000)).toBe("₹15,000");
    expect(rupees(150000)).toBe("₹1,50,000");
    expect(describeLimit(15000)).toBe(
      "Bills under ₹15,000 are added without asking. ₹15,000 or more waits for your yes.",
    );
    expect(describeLimit(0)).toBe("Every bill waits for your yes before it's added.");
    expect(limitLabel(0)).toBe("every bill");
  });
});
