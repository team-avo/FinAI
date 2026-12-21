import { describe, expect, it } from "vitest";
import { inPeriod, lastTwelveMonths, monthKey, periodFor } from "./periods";

// 21 Dec 2026, 12:30 pm in India.
const NOW = new Date("2026-12-21T07:00:00Z");
/** Midnight in India on that date, as an instant. */
const ist = (date: string) => new Date(`${date}T00:00:00+05:30`);

describe("periodFor", () => {
  it("gives this month in Indian time", () => {
    expect(periodFor("month", 0, NOW)).toMatchObject({
      label: "December 2026",
      range: "",
      start: ist("2026-12-01"),
      end: ist("2027-01-01"),
    });
  });

  it("counts quarters, halves and years from April", () => {
    expect(periodFor("quarter", 0, NOW)).toMatchObject({
      label: "Q3 FY 2026-27",
      range: "Oct – Dec 2026",
      start: ist("2026-10-01"),
      end: ist("2027-01-01"),
    });
    expect(periodFor("half", 0, NOW)).toMatchObject({
      label: "H2 FY 2026-27",
      range: "Oct 2026 – Mar 2027",
      start: ist("2026-10-01"),
      end: ist("2027-04-01"),
    });
    expect(periodFor("year", 0, NOW)).toMatchObject({
      label: "FY 2026-27",
      range: "Apr 2026 – Mar 2027",
      start: ist("2026-04-01"),
      end: ist("2027-04-01"),
    });
  });

  it("steps back across years", () => {
    expect(periodFor("month", -12, NOW).label).toBe("December 2025");
    expect(periodFor("quarter", -1, NOW).label).toBe("Q2 FY 2026-27");
    expect(periodFor("quarter", -3, NOW)).toMatchObject({
      label: "Q4 FY 2025-26",
      range: "Jan – Mar 2026",
      start: ist("2026-01-01"),
    });
    expect(periodFor("half", -1, NOW).label).toBe("H1 FY 2026-27");
    expect(periodFor("year", -1, NOW).label).toBe("FY 2025-26");
  });

  it("puts January to March in the financial year that began the April before", () => {
    const feb = new Date("2027-02-10T10:00:00Z");
    expect(periodFor("quarter", 0, feb).label).toBe("Q4 FY 2026-27");
    expect(periodFor("half", 0, feb).label).toBe("H2 FY 2026-27");
    expect(periodFor("year", 0, feb).label).toBe("FY 2026-27");
  });

  it("uses India's date, not UTC's, near midnight", () => {
    // 31 Mar 2027, 8:00 pm UTC is already 1 Apr 2027 in India.
    const late = new Date("2027-03-31T20:00:00Z");
    expect(periodFor("month", 0, late).label).toBe("April 2027");
    expect(periodFor("year", 0, late).label).toBe("FY 2027-28");
  });

  it("has no bounds for all time", () => {
    expect(periodFor("all", 0, NOW)).toEqual({
      kind: "all",
      offset: 0,
      start: null,
      end: null,
      label: "All time",
      range: "",
    });
  });
});

describe("inPeriod", () => {
  const q3 = periodFor("quarter", 0, NOW);

  it("includes the start and excludes the end", () => {
    expect(inPeriod(q3, ist("2026-10-01"))).toBe(true);
    expect(inPeriod(q3, new Date(ist("2026-10-01").getTime() - 1))).toBe(false);
    expect(inPeriod(q3, ist("2027-01-01"))).toBe(false);
  });

  it("includes everything for all time", () => {
    expect(inPeriod(periodFor("all"), new Date(0))).toBe(true);
  });
});

describe("months", () => {
  it("lists the last 12 months, oldest first", () => {
    const months = lastTwelveMonths(NOW);
    expect(months).toHaveLength(12);
    expect(months[0]).toMatchObject({
      key: "2026-01",
      label: "Jan 2026",
      start: ist("2026-01-01"),
    });
    expect(months[11]).toMatchObject({ key: "2026-12", label: "Dec 2026", end: ist("2027-01-01") });
  });

  it("keys an instant by its Indian month", () => {
    expect(monthKey(new Date("2026-11-30T19:00:00Z"))).toBe("2026-12");
    expect(monthKey(new Date("2026-11-30T18:00:00Z"))).toBe("2026-11");
  });
});
