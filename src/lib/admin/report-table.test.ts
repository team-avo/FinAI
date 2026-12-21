import { describe, expect, it } from "vitest";
import { csvCell, type SortableRow, sortRows, tenure } from "./report-table";

const row = (name: string, over: Partial<SortableRow> = {}): SortableRow => ({
  name,
  plan: null,
  since: new Date("2026-06-01T00:00:00Z"),
  members: 1,
  revenue: 0,
  lifetime: 0,
  ...over,
});

const names = (rows: SortableRow[]) => rows.map((r) => r.name);

describe("sortRows", () => {
  const rows = [
    row("beta Foods", { plan: "pro", revenue: 500, members: 3 }),
    row("Acme Traders", { plan: "exclusive", revenue: 500, members: 1 }),
    row("Zed Co", { plan: null, revenue: 2000, members: 2 }),
    row("Company 10", { plan: "basic", since: new Date("2026-12-01T00:00:00Z") }),
    row("Company 9", { plan: "basic", since: new Date("2025-01-01T00:00:00Z") }),
  ];

  it("sorts A–Z and Z–A, ignoring case and counting numbers as numbers", () => {
    expect(names(sortRows(rows, { key: "name", dir: "asc" }))).toEqual([
      "Acme Traders",
      "beta Foods",
      "Company 9",
      "Company 10",
      "Zed Co",
    ]);
    expect(names(sortRows(rows, { key: "name", dir: "desc" }))[0]).toBe("Zed Co");
  });

  it("sorts by revenue, with ties A–Z", () => {
    expect(names(sortRows(rows, { key: "revenue", dir: "desc" })).slice(0, 3)).toEqual([
      "Zed Co",
      "Acme Traders",
      "beta Foods",
    ]);
  });

  it("puts companies with no plan last either way", () => {
    expect(names(sortRows(rows, { key: "plan", dir: "desc" }))).toEqual([
      "Acme Traders",
      "beta Foods",
      "Company 9",
      "Company 10",
      "Zed Co",
    ]);
    expect(names(sortRows(rows, { key: "plan", dir: "asc" })).at(-1)).toBe("Zed Co");
    expect(names(sortRows(rows, { key: "plan", dir: "asc" }))[0]).toBe("Company 9");
  });

  it("sorts newest and oldest customers", () => {
    expect(names(sortRows(rows, { key: "since", dir: "desc" }))[0]).toBe("Company 10");
    expect(names(sortRows(rows, { key: "since", dir: "asc" }))[0]).toBe("Company 9");
  });

  it("leaves the input alone", () => {
    const copy = [...rows];
    sortRows(rows, { key: "members", dir: "desc" });
    expect(rows).toEqual(copy);
  });
});

describe("tenure", () => {
  const now = new Date("2026-12-21T07:00:00Z");
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);

  it("reads naturally", () => {
    expect(tenure(daysAgo(0), now)).toBe("Today");
    expect(tenure(daysAgo(1), now)).toBe("1 day");
    expect(tenure(daysAgo(12), now)).toBe("12 days");
    expect(tenure(daysAgo(31), now)).toBe("1 month");
    expect(tenure(daysAgo(100), now)).toBe("3 months");
    expect(tenure(daysAgo(366), now)).toBe("1 yr");
    expect(tenure(daysAgo(430), now)).toBe("1 yr 2 mo");
  });
});

describe("csvCell", () => {
  it("quotes commas, quotes and line breaks", () => {
    expect(csvCell("Acme, Pune")).toBe('"Acme, Pune"');
    expect(csvCell('The "Best" Co')).toBe('"The ""Best"" Co"');
    expect(csvCell("a\nb")).toBe('"a\nb"');
    expect(csvCell(null)).toBe("");
    expect(csvCell(42)).toBe("42");
  });

  it("stops a spreadsheet running text as a formula", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("+91 98123")).toBe("'+91 98123");
    expect(csvCell("@sum")).toBe("'@sum");
    expect(csvCell(-200)).toBe("-200");
  });
});
