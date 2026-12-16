import { describe, expect, it } from "vitest";
import { niceTicks } from "@/components/portal/sales-chart";
import type { ExpenseRecord, InvoiceRecord } from "@/lib/dashboard/types";
import { activitySource, describeActivity } from "./activity";
import { csvCell, toCsv } from "./csv";
import {
  agedReceivables,
  agingBucket,
  fyLabel,
  fyStartFor,
  gstSummary,
  isoDay,
  mergeClients,
  monthlySeries,
  periodAvailable,
  periodRange,
  profitAndLoss,
  salesByClient,
} from "./statements";

function inv(p: Partial<InvoiceRecord> & Pick<InvoiceRecord, "id" | "total">): InvoiceRecord {
  return {
    number: `INV-${p.id}`,
    customerId: "c1",
    customerName: "Sharma Textiles",
    issueDate: "2026-12-05",
    dueDate: "2026-12-20",
    status: "sent",
    amountPaid: 0,
    amountDue: p.total,
    daysOverdue: 0,
    gstTreatment: "intra",
    cgst: 0,
    sgst: 0,
    igst: 0,
    lines: [],
    ...p,
  };
}

function exp(p: Partial<ExpenseRecord> & Pick<ExpenseRecord, "id" | "amount">): ExpenseRecord {
  return {
    date: "2026-12-03",
    vendorName: "Metro Cash & Carry",
    vendorId: "v1",
    category: "Office supplies",
    categoryCode: "6100",
    taxAmount: 0,
    totalAmount: p.amount + (p.taxAmount ?? 0),
    hasReceipt: true,
    source: "whatsapp",
    ...p,
  };
}

const DEC = { from: "2026-12-01", to: "2026-12-31" };

describe("periods", () => {
  it("starts the financial year on 1 April", () => {
    expect(isoDay(fyStartFor(new Date(2026, 11, 16)))).toBe("2026-04-01");
    expect(isoDay(fyStartFor(new Date(2027, 2, 31)))).toBe("2026-04-01");
    expect(isoDay(fyStartFor(new Date(2027, 3, 1)))).toBe("2027-04-01");
    expect(fyLabel(new Date(2026, 11, 16))).toBe("FY 2026–27");
  });

  it("uses financial-year quarters", () => {
    const q = (y: number, m: number) => {
      const p = periodRange("this_quarter", new Date(y, m, 10));
      return [p.from, p.to];
    };
    expect(q(2026, 11)).toEqual(["2026-10-01", "2026-12-31"]);
    expect(q(2027, 0)).toEqual(["2027-01-01", "2027-03-31"]);
    expect(q(2026, 3)).toEqual(["2026-04-01", "2026-06-30"]);
    expect(q(2026, 8)).toEqual(["2026-07-01", "2026-09-30"]);
  });

  it("covers whole months and the whole year", () => {
    const now = new Date(2026, 11, 16);
    expect(periodRange("this_month", now)).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
    expect(periodRange("last_month", now)).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
    expect(periodRange("this_fy", now)).toMatchObject({ from: "2026-04-01", to: "2027-03-31" });
  });

  it("doesn't offer last month when it falls in the previous financial year", () => {
    expect(periodAvailable("last_month", new Date(2026, 3, 10))).toBe(false);
    expect(periodAvailable("last_month", new Date(2026, 4, 10))).toBe(true);
  });
});

describe("profit and loss", () => {
  const invoices = [
    inv({ id: "1", total: 11800, cgst: 900, sgst: 900 }),
    inv({ id: "2", total: 5900, igst: 900, status: "paid", amountPaid: 5900, amountDue: 0 }),
    inv({ id: "draft", total: 99999, status: "draft", amountDue: 0 }),
    inv({ id: "void", total: 88888, status: "void", amountDue: 0 }),
    inv({ id: "nov", total: 1000, issueDate: "2026-11-30" }),
  ];
  const expenses = [
    exp({ id: "a", amount: 2000, taxAmount: 360 }),
    exp({ id: "b", amount: 1000, category: "Travel" }),
    exp({ id: "c", amount: 500 }),
    exp({ id: "old", amount: 7000, date: "2026-11-02" }),
  ];

  it("counts raised invoices before GST and leaves out drafts and void", () => {
    const pl = profitAndLoss(invoices, expenses, DEC);
    expect(pl.sales).toBe(10000 + 5000);
    expect(pl.invoiceCount).toBe(2);
  });

  it("groups expenses before GST by category, largest first", () => {
    const pl = profitAndLoss(invoices, expenses, DEC);
    expect(pl.expenseLines).toEqual([
      { name: "Office supplies", amount: 2500, count: 2 },
      { name: "Travel", amount: 1000, count: 1 },
    ]);
    expect(pl.totalExpenses).toBe(3500);
    expect(pl.netProfit).toBe(11500);
    expect(pl.marginPct).toBeCloseTo((11500 / 15000) * 100);
  });

  it("has no margin without sales", () => {
    expect(profitAndLoss([], expenses, DEC).marginPct).toBeNull();
  });

  it("builds a month-by-month series for the year so far", () => {
    const series = monthlySeries(invoices, expenses, new Date(2026, 11, 16));
    expect(series.map((m) => m.key)).toEqual([
      "2026-04",
      "2026-05",
      "2026-06",
      "2026-07",
      "2026-08",
      "2026-09",
      "2026-10",
      "2026-11",
      "2026-12",
    ]);
    expect(series.at(-2)).toMatchObject({ sales: 1000, expenses: 7000, profit: -6000 });
    expect(series.at(-1)).toMatchObject({ sales: 15000, expenses: 3500 });
  });

  it("splits GST collected from GST paid", () => {
    expect(gstSummary(invoices, expenses, DEC)).toMatchObject({
      cgst: 900,
      sgst: 900,
      igst: 900,
      output: 2700,
      input: 360,
      net: 2340,
      invoiceCount: 2,
      billCount: 3,
    });
  });
});

describe("money owed", () => {
  it("buckets by days late", () => {
    expect(agingBucket(0)).toBe("current");
    expect(agingBucket(1)).toBe("d1_30");
    expect(agingBucket(30)).toBe("d1_30");
    expect(agingBucket(31)).toBe("d31_60");
    expect(agingBucket(90)).toBe("d61_90");
    expect(agingBucket(91)).toBe("d90");
  });

  it("totals unpaid invoices by client and ignores paid, draft and void ones", () => {
    const { rows, totals } = agedReceivables([
      inv({ id: "1", total: 1000, daysOverdue: 0 }),
      inv({ id: "2", total: 2000, daysOverdue: 45 }),
      inv({ id: "3", total: 500, customerId: "c2", customerName: "Nimbus", daysOverdue: 120 }),
      inv({ id: "4", total: 700, status: "paid", amountPaid: 700, amountDue: 0 }),
      inv({ id: "5", total: 900, status: "draft", amountDue: 900 }),
    ]);
    expect(totals).toMatchObject({ current: 1000, d31_60: 2000, d90: 500, total: 3500 });
    expect(rows[0]).toMatchObject({ id: "c1", total: 3000, invoiceCount: 2, oldestDays: 45 });
    expect(rows[1]).toMatchObject({ id: "c2", d90: 500 });
  });
});

describe("clients", () => {
  it("joins the client list with invoices by id, then by name, and adds invoiced strangers", () => {
    const rows = mergeClients(
      [
        { id: "c1", name: "Sharma Textiles", gstin: "27ABCDE1234F1Z5" },
        { id: "c9", name: "Nimbus Media" },
        { id: "c7", name: "Never Billed" },
      ],
      [
        inv({ id: "1", total: 1000, daysOverdue: 3 }),
        inv({ id: "2", total: 400, customerId: "cust-x", customerName: "  nimbus   media " }),
        inv({ id: "3", total: 300, customerId: "c5", customerName: "Walk-in Co" }),
        inv({ id: "4", total: 600, status: "void", amountDue: 0 }),
      ],
    );
    const by = Object.fromEntries(rows.map((r) => [r.name, r.totals]));
    expect(by["Sharma Textiles"]).toMatchObject({ invoiced: 1000, overdue: 1000, invoiceCount: 1 });
    expect(by["Nimbus Media"]).toMatchObject({ invoiced: 400, invoiceCount: 1 });
    expect(by["Never Billed"]).toMatchObject({ invoiced: 0, invoiceCount: 0, lastInvoice: null });
    expect(by["Walk-in Co"]).toMatchObject({ invoiced: 300 });
    expect(rows).toHaveLength(4);
  });

  it("ranks sales by client before GST", () => {
    const rows = salesByClient(
      [
        inv({ id: "1", total: 1180, cgst: 90, sgst: 90 }),
        inv({ id: "2", total: 5000, customerId: "c2", customerName: "Nimbus" }),
      ],
      DEC,
    );
    expect(rows.map((r) => [r.name, r.sales])).toEqual([
      ["Nimbus", 5000],
      ["Sharma Textiles", 1000],
    ]);
  });
});

describe("csv", () => {
  it("quotes and defuses cells", () => {
    expect(csvCell('Sharma, "ST"')).toBe('"Sharma, ""ST"""');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell(1234.567)).toBe("1234.57");
    expect(csvCell(null)).toBe("");
    expect(toCsv(["a", "b"], [[1, "x"]])).toBe("a,b\r\n1,x");
  });
});

describe("activity", () => {
  const entry = (p: Partial<Parameters<typeof describeActivity>[0]>) => ({
    id: "a1",
    actor: "ai_whatsapp",
    action: "tool:recordExpense",
    entityType: null,
    entityRef: null,
    input: null,
    output: null,
    success: true,
    createdAt: "2026-12-16T05:00:00.000Z",
    ...p,
  });

  it("describes known actions with their details", () => {
    const l = describeActivity(
      entry({
        action: "tool:draftZohoInvoice",
        input: { customerName: "Sharma Textiles", amount: 45000 },
        output: { invoiceNumber: "INV-0042", zohoInvoiceId: "z1" },
      }),
    );
    expect(l).toMatchObject({
      title: "Drafted invoice INV-0042 for your approval",
      detail: "Sharma Textiles · ₹45,000",
      kind: "invoice",
      source: "WhatsApp",
    });
  });

  it("never shows raw error text", () => {
    const l = describeActivity(
      entry({
        action: "approval:post_failed",
        success: false,
        output: { error: "ECONNRESET at 10.0.0.1" },
      }),
    );
    expect(JSON.stringify(l)).not.toContain("ECONNRESET");
    expect(l.ok).toBe(false);
  });

  it("counts only finished drafts and bills", () => {
    expect(describeActivity(entry({ action: "tool:draftZohoInvoice" })).counts).toBe("invoice");
    expect(describeActivity(entry({ action: "tool:recordExpense" })).counts).toBe("bill");
    // Same filter group, but not a draft or a bill.
    expect(describeActivity(entry({ action: "tool:createZohoClient" })).counts).toBeUndefined();
    expect(describeActivity(entry({ action: "tool:learnVendorCategory" })).counts).toBeUndefined();
    // A failed attempt isn't counted.
    expect(
      describeActivity(entry({ action: "tool:recordExpense", success: false })).counts,
    ).toBeUndefined();
  });

  it("makes unknown actions readable and names the source", () => {
    expect(describeActivity(entry({ action: "tool:somethingNew" })).title).toBe("Something new");
    expect(activitySource("user:abc")).toBe("You");
    expect(activitySource("cron")).toBe("Automatic");
  });
});

describe("chart axis", () => {
  it("uses round steps", () => {
    expect(niceTicks(242_000)).toEqual([0, 100_000, 200_000, 300_000]);
    expect(niceTicks(59_600)).toEqual([0, 20_000, 40_000, 60_000]);
    expect(niceTicks(9_000)).toEqual([0, 2_500, 5_000, 7_500, 10_000]);
    expect(niceTicks(0)).toEqual([0]);
  });
});
