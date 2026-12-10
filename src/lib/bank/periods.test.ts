import { describe, expect, it } from "vitest";
import { financialYearStart, formatRange, indiaDate, resolvePeriod } from "./periods";

// Thursday 11 December 2026.
const TODAY = "2026-12-11";

describe("indiaDate", () => {
  it("uses India time, which is ahead of UTC", () => {
    // 20:00 UTC on 10 Dec is 01:30 on 11 Dec in India.
    expect(indiaDate(new Date("2026-12-10T20:00:00Z"))).toBe("2026-12-11");
    expect(indiaDate(new Date("2026-12-10T18:00:00Z"))).toBe("2026-12-10");
  });
});

describe("resolvePeriod", () => {
  it("covers yesterday and compares with the day before", () => {
    const p = resolvePeriod("yesterday", TODAY);
    expect(p.range).toEqual({ from: "2026-12-10", to: "2026-12-10" });
    expect(p.label).toBe("Yesterday (10 Dec 2026)");
    expect(p.previous?.range).toEqual({ from: "2026-12-09", to: "2026-12-09" });
  });

  it("runs this week from Monday and compares with the same days last week", () => {
    const p = resolvePeriod("this_week", TODAY);
    expect(p.range).toEqual({ from: "2026-12-07", to: "2026-12-11" });
    expect(p.previous?.range).toEqual({ from: "2026-11-30", to: "2026-12-04" });
    expect(p.label).toBe("This week (7–11 Dec 2026)");
  });

  it("treats Sunday as the end of the week", () => {
    expect(resolvePeriod("this_week", "2026-12-13").range.from).toBe("2026-12-07");
    expect(resolvePeriod("this_week", "2026-12-14").range.from).toBe("2026-12-14");
  });

  it("gives last week as Monday to Sunday", () => {
    const p = resolvePeriod("last_week", TODAY);
    expect(p.range).toEqual({ from: "2026-11-30", to: "2026-12-06" });
    expect(p.previous?.range).toEqual({ from: "2026-11-23", to: "2026-11-29" });
  });

  it("compares this month so far with the same days last month", () => {
    const p = resolvePeriod("this_month", TODAY);
    expect(p.range).toEqual({ from: "2026-12-01", to: "2026-12-11" });
    expect(p.previous?.range).toEqual({ from: "2026-11-01", to: "2026-11-11" });
  });

  it("stops the comparison at the end of a shorter month", () => {
    const p = resolvePeriod("this_month", "2027-03-31");
    expect(p.previous?.range).toEqual({ from: "2027-02-01", to: "2027-02-28" });
  });

  it("gives last month in full, across a year end", () => {
    const p = resolvePeriod("last_month", "2027-01-15");
    expect(p.range).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(p.previous?.range).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(p.label).toBe("Last month (December 2026)");
  });

  it("starts the financial year on 1 April", () => {
    expect(resolvePeriod("this_year", TODAY).range).toEqual({ from: "2026-04-01", to: TODAY });
    expect(financialYearStart("2027-03-31")).toBe("2026-04-01");
    expect(financialYearStart("2027-04-01")).toBe("2027-04-01");
    expect(resolvePeriod("this_year", TODAY).previous).toBeUndefined();
  });

  it("accepts custom dates in either order, and rejects bad ones", () => {
    expect(resolvePeriod("custom", TODAY, { from: "2026-11-30", to: "2026-11-01" }).range).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(resolvePeriod("custom", TODAY, { from: "2026-11-05" }).range).toEqual({
      from: "2026-11-05",
      to: "2026-11-05",
    });
    expect(() => resolvePeriod("custom", TODAY, { from: "2026-02-30" })).toThrow(RangeError);
    expect(() => resolvePeriod("custom", TODAY, {})).toThrow(RangeError);
  });
});

describe("formatRange", () => {
  it("shortens ranges inside one month or year", () => {
    expect(formatRange({ from: "2026-12-07", to: "2026-12-11" })).toBe("7–11 Dec 2026");
    expect(formatRange({ from: "2026-11-28", to: "2026-12-04" })).toBe("28 Nov–4 Dec 2026");
    expect(formatRange({ from: "2026-12-28", to: "2027-01-03" })).toBe("28 Dec 2026–3 Jan 2027");
  });
});
