import { describe, expect, it } from "vitest";
import { formatSummaryTime, indiaTime, isSummaryTime, parseSummaryTime } from "./summary-time";

describe("parseSummaryTime", () => {
  it.each([
    ["7pm", "19:00"],
    ["7 pm", "19:00"],
    ["7:30 pm", "19:30"],
    ["7.30pm", "19:30"],
    ["19:00", "19:00"],
    ["9 am", "09:00"],
    ["12 pm", "12:00"],
    ["12am", "00:00"],
    ["noon", "12:00"],
    ["9", "09:00"],
    ["7", "19:00"],
    ["7:10 pm", "19:00"],
    ["7:20 pm", "19:30"],
    ["11:50 pm", "00:00"],
  ])("reads %s as %s", (input, expected) => {
    expect(parseSummaryTime(input)).toBe(expected);
  });

  it("refuses what isn't a time", () => {
    expect(parseSummaryTime("13 pm")).toBeNull();
    expect(parseSummaryTime("25:00")).toBeNull();
    expect(parseSummaryTime("7:75")).toBeNull();
    expect(parseSummaryTime("evening")).toBeNull();
  });
});

describe("times", () => {
  it("shows a stored time the way people say it", () => {
    expect(formatSummaryTime("19:00")).toBe("7:00 pm");
    expect(formatSummaryTime("09:30")).toBe("9:30 am");
    expect(formatSummaryTime("12:00")).toBe("12:00 pm");
    expect(formatSummaryTime("00:30")).toBe("12:30 am");
  });

  it("only stores times on the hour or half hour", () => {
    expect(isSummaryTime("19:00")).toBe(true);
    expect(isSummaryTime("09:30")).toBe(true);
    expect(isSummaryTime("09:15")).toBe(false);
    expect(isSummaryTime("24:00")).toBe(false);
    expect(isSummaryTime("9:00")).toBe(false);
  });

  it("reads the time in India", () => {
    expect(indiaTime(new Date("2026-12-22T04:00:00Z"))).toBe("09:30");
    expect(indiaTime(new Date("2026-12-22T18:45:00Z"))).toBe("00:15");
  });
});
