/**
 * Statement maths for the customer portal (Home, Clients, Invoices, Reports).
 *
 * Everything here works on the books feed (`aggregate.get`): the same lists
 * whether a company's books come from Zoho Books or from FinAI's own records,
 * so every page shows the same numbers. Pure functions, no I/O.
 *
 * Conventions:
 * - Sales are invoices that were actually raised: drafts (still waiting for
 *   approval) and void invoices are left out of every total.
 * - The profit and loss uses sales and expenses before GST: GST collected is
 *   owed to the government and GST paid on bills is input credit.
 * - The feed covers the current financial year (from 1 April), so periods
 *   that start before it are not offered.
 */
import type { ExpenseRecord, InvoiceRecord } from "@/lib/dashboard/types";

// ── Dates ──────────────────────────────────────────────────────────────────

/** A date as YYYY-MM-DD in local time (the format the feed uses). */
export function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 1 April of the financial year that `now` falls in. */
export function fyStartFor(now: Date): Date {
  const year = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  return new Date(year, 3, 1);
}

/** "FY 2026–27" for the financial year that `now` falls in. */
export function fyLabel(now: Date): string {
  const y = fyStartFor(now).getFullYear();
  return `FY ${y}–${String((y + 1) % 100).padStart(2, "0")}`;
}

export type PeriodKey = "this_month" | "last_month" | "this_quarter" | "this_fy";

export interface Period {
  key: PeriodKey;
  label: string;
  /** First day, YYYY-MM-DD. */
  from: string;
  /** Last day (inclusive), YYYY-MM-DD. */
  to: string;
}

export const PERIOD_KEYS: PeriodKey[] = ["this_month", "last_month", "this_quarter", "this_fy"];

const MONTH = new Intl.DateTimeFormat("en-IN", { month: "short" });

export function periodRange(key: PeriodKey, now: Date = new Date()): Period {
  const y = now.getFullYear();
  const m = now.getMonth();
  const range = (from: Date, to: Date, label: string): Period => ({
    key,
    label,
    from: isoDay(from),
    to: isoDay(to),
  });
  switch (key) {
    case "this_month":
      return range(new Date(y, m, 1), new Date(y, m + 1, 0), "This month");
    case "last_month":
      return range(new Date(y, m - 1, 1), new Date(y, m, 0), "Last month");
    case "this_quarter": {
      // Indian financial-year quarters: Apr–Jun, Jul–Sep, Oct–Dec, Jan–Mar.
      const startMonth = m - (((m - 3 + 12) % 12) % 3);
      const from = new Date(y, startMonth, 1);
      const to = new Date(y, startMonth + 3, 0);
      return range(from, to, `This quarter (${MONTH.format(from)}–${MONTH.format(to)})`);
    }
    case "this_fy": {
      const from = fyStartFor(now);
      return range(
        from,
        new Date(from.getFullYear() + 1, 2, 31),
        `This financial year (${fyLabel(now)})`,
      );
    }
  }
}

/** Whether the feed has data for the whole period (it starts at the financial year). */
export function periodAvailable(key: PeriodKey, now: Date = new Date()): boolean {
  return periodRange(key, now).from >= isoDay(fyStartFor(now));
}

const DAY = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short" });
const DAY_YEAR = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
});

/** "1 Dec – 31 Dec 2026" */
export function fmtRange(p: Pick<Period, "from" | "to">): string {
  const from = new Date(`${p.from}T00:00:00`);
  const to = new Date(`${p.to}T00:00:00`);
  const sameYear = from.getFullYear() === to.getFullYear();
  return `${(sameYear ? DAY : DAY_YEAR).format(from)} – ${DAY_YEAR.format(to)}`;
}

export function inPeriod(day: string, p: Pick<Period, "from" | "to">): boolean {
  const d = day.slice(0, 10);
  return d >= p.from && d <= p.to;
}

// ── Invoices ───────────────────────────────────────────────────────────────

/** Raised for real: not a draft waiting for approval and not void. */
export function isBilled(inv: InvoiceRecord): boolean {
  return inv.status !== "draft" && inv.status !== "void";
}

export function gstOf(inv: InvoiceRecord): number {
  return inv.cgst + inv.sgst + inv.igst;
}

/** Sales value before GST. */
export function netSales(inv: InvoiceRecord): number {
  return inv.total - gstOf(inv);
}

/** Percentage change from `prev` to `curr`; null when there is nothing to compare. */
export function pctChange(curr: number, prev: number): number | null {
  if (prev === 0) return null;
  return ((curr - prev) / Math.abs(prev)) * 100;
}

// ── Profit and loss ────────────────────────────────────────────────────────

export interface Line {
  name: string;
  amount: number;
  count: number;
}

export interface ProfitAndLoss {
  /** Sales before GST. */
  sales: number;
  invoiceCount: number;
  /** Expenses before GST, by category, largest first. */
  expenseLines: Line[];
  totalExpenses: number;
  netProfit: number;
  /** Net profit as a share of sales; null without sales. */
  marginPct: number | null;
}

function groupLines<T>(items: T[], key: (t: T) => string, amount: (t: T) => number): Line[] {
  const map = new Map<string, Line>();
  for (const it of items) {
    const name = key(it);
    const line = map.get(name) ?? { name, amount: 0, count: 0 };
    line.amount += amount(it);
    line.count += 1;
    map.set(name, line);
  }
  return [...map.values()].sort((a, b) => b.amount - a.amount);
}

export function expensesIn(expenses: ExpenseRecord[], p: Pick<Period, "from" | "to">) {
  return expenses.filter((e) => inPeriod(e.date, p));
}

export function salesIn(invoices: InvoiceRecord[], p: Pick<Period, "from" | "to">) {
  return invoices.filter((i) => isBilled(i) && inPeriod(i.issueDate, p));
}

export function expensesByCategory(expenses: ExpenseRecord[]): Line[] {
  return groupLines(
    expenses,
    (e) => e.category?.trim() || "Uncategorised",
    (e) => e.amount,
  );
}

export function expensesByVendor(expenses: ExpenseRecord[]): Line[] {
  return groupLines(
    expenses,
    (e) => e.vendorName?.trim() || "Unknown vendor",
    (e) => e.totalAmount,
  );
}

export function profitAndLoss(
  invoices: InvoiceRecord[],
  expenses: ExpenseRecord[],
  p: Pick<Period, "from" | "to">,
): ProfitAndLoss {
  const billed = salesIn(invoices, p);
  const spent = expensesIn(expenses, p);
  const sales = billed.reduce((s, i) => s + netSales(i), 0);
  const expenseLines = expensesByCategory(spent);
  const totalExpenses = expenseLines.reduce((s, l) => s + l.amount, 0);
  const netProfit = sales - totalExpenses;
  return {
    sales,
    invoiceCount: billed.length,
    expenseLines,
    totalExpenses,
    netProfit,
    marginPct: sales > 0 ? (netProfit / sales) * 100 : null,
  };
}

export interface MonthPoint {
  /** YYYY-MM */
  key: string;
  /** "Apr" */
  label: string;
  sales: number;
  expenses: number;
  profit: number;
}

/** Sales and expenses (before GST) for each month of the financial year so far. */
export function monthlySeries(
  invoices: InvoiceRecord[],
  expenses: ExpenseRecord[],
  now: Date = new Date(),
): MonthPoint[] {
  const start = fyStartFor(now);
  const out: MonthPoint[] = [];
  for (let d = new Date(start); d <= now; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    const p = {
      from: isoDay(d),
      to: isoDay(new Date(d.getFullYear(), d.getMonth() + 1, 0)),
    };
    const pl = profitAndLoss(invoices, expenses, p);
    out.push({
      key: p.from.slice(0, 7),
      label: MONTH.format(d),
      sales: pl.sales,
      expenses: pl.totalExpenses,
      profit: pl.netProfit,
    });
  }
  return out;
}

// ── Money owed (aged receivables) ──────────────────────────────────────────

export const AGING_BUCKETS = [
  { key: "current", label: "Not yet due" },
  { key: "d1_30", label: "1–30 days late" },
  { key: "d31_60", label: "31–60 days late" },
  { key: "d61_90", label: "61–90 days late" },
  { key: "d90", label: "Over 90 days late" },
] as const;

export type AgingKey = (typeof AGING_BUCKETS)[number]["key"];
export type AgingAmounts = Record<AgingKey, number> & { total: number };

export function agingBucket(daysOverdue: number): AgingKey {
  if (daysOverdue <= 0) return "current";
  if (daysOverdue <= 30) return "d1_30";
  if (daysOverdue <= 60) return "d31_60";
  if (daysOverdue <= 90) return "d61_90";
  return "d90";
}

const zeroAging = (): AgingAmounts => ({
  current: 0,
  d1_30: 0,
  d31_60: 0,
  d61_90: 0,
  d90: 0,
  total: 0,
});

export interface AgingRow extends AgingAmounts {
  id: string;
  name: string;
  invoiceCount: number;
  /** Days the oldest unpaid invoice is past due (0 when none is late). */
  oldestDays: number;
}

/** Unpaid invoices by client and by how late they are, largest balance first. */
export function agedReceivables(invoices: InvoiceRecord[]): {
  rows: AgingRow[];
  totals: AgingAmounts;
} {
  const rows = new Map<string, AgingRow>();
  const totals = zeroAging();
  for (const inv of invoices) {
    if (!isBilled(inv) || inv.amountDue <= 0) continue;
    const bucket = agingBucket(inv.daysOverdue);
    const row = rows.get(inv.customerId) ?? {
      id: inv.customerId,
      name: inv.customerName,
      invoiceCount: 0,
      oldestDays: 0,
      ...zeroAging(),
    };
    row[bucket] += inv.amountDue;
    row.total += inv.amountDue;
    row.invoiceCount += 1;
    row.oldestDays = Math.max(row.oldestDays, inv.daysOverdue);
    rows.set(inv.customerId, row);
    totals[bucket] += inv.amountDue;
    totals.total += inv.amountDue;
  }
  return { rows: [...rows.values()].sort((a, b) => b.total - a.total), totals };
}

// ── GST ────────────────────────────────────────────────────────────────────

export interface GstSummary {
  cgst: number;
  sgst: number;
  igst: number;
  /** GST charged on sales. */
  output: number;
  /** GST paid on recorded bills (input tax credit, before eligibility checks). */
  input: number;
  /** Output minus input: an estimate of what is payable. */
  net: number;
  invoiceCount: number;
  billCount: number;
}

export function gstSummary(
  invoices: InvoiceRecord[],
  expenses: ExpenseRecord[],
  p: Pick<Period, "from" | "to">,
): GstSummary {
  const billed = salesIn(invoices, p);
  const spent = expensesIn(expenses, p);
  const cgst = billed.reduce((s, i) => s + i.cgst, 0);
  const sgst = billed.reduce((s, i) => s + i.sgst, 0);
  const igst = billed.reduce((s, i) => s + i.igst, 0);
  const output = cgst + sgst + igst;
  const input = spent.reduce((s, e) => s + e.taxAmount, 0);
  return {
    cgst,
    sgst,
    igst,
    output,
    input,
    net: output - input,
    invoiceCount: billed.length,
    billCount: spent.length,
  };
}

// ── Clients ────────────────────────────────────────────────────────────────

export interface ClientTotals {
  /** Billed invoices including GST. */
  invoiced: number;
  received: number;
  outstanding: number;
  overdue: number;
  invoiceCount: number;
  /** YYYY-MM-DD of the latest billed invoice. */
  lastInvoice: string | null;
}

export const emptyTotals = (): ClientTotals => ({
  invoiced: 0,
  received: 0,
  outstanding: 0,
  overdue: 0,
  invoiceCount: 0,
  lastInvoice: null,
});

export function addInvoice(t: ClientTotals, inv: InvoiceRecord): void {
  if (!isBilled(inv)) return;
  t.invoiced += inv.total;
  t.received += inv.amountPaid;
  t.outstanding += inv.amountDue;
  if (inv.daysOverdue > 0) t.overdue += inv.amountDue;
  t.invoiceCount += 1;
  if (!t.lastInvoice || inv.issueDate > t.lastInvoice) t.lastInvoice = inv.issueDate.slice(0, 10);
}

/** Client details from Zoho Books or FinAI's contacts. */
export interface ClientInfo {
  id: string;
  name: string;
  company?: string | null;
  email?: string | null;
  phone?: string | null;
  gstin?: string | null;
  state?: string | null;
}

export interface ClientRow extends ClientInfo {
  totals: ClientTotals;
}

export const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Every client: the client list joined with this year's invoices (by id, or by
 * name where an invoice has no matching id), plus anyone invoiced who isn't
 * in the list.
 */
export function mergeClients(list: ClientInfo[], invoices: InvoiceRecord[]): ClientRow[] {
  const rows: ClientRow[] = list.map((c) => ({ ...c, totals: emptyTotals() }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const byName = new Map<string, ClientRow>();
  for (const r of rows) if (!byName.has(nameKey(r.name))) byName.set(nameKey(r.name), r);

  for (const inv of invoices) {
    let row = byId.get(inv.customerId) ?? byName.get(nameKey(inv.customerName));
    if (!row) {
      row = { id: inv.customerId, name: inv.customerName, totals: emptyTotals() };
      rows.push(row);
      byId.set(row.id, row);
      byName.set(nameKey(row.name), row);
    }
    addInvoice(row.totals, inv);
  }
  return rows;
}

/** Invoices that belong to a client row (same matching as mergeClients). */
export function invoicesForClient(client: ClientInfo, invoices: InvoiceRecord[]): InvoiceRecord[] {
  const key = nameKey(client.name);
  return invoices.filter((i) => i.customerId === client.id || nameKey(i.customerName) === key);
}

/** Sales (before GST) by client for a period, largest first. */
export function salesByClient(invoices: InvoiceRecord[], p: Pick<Period, "from" | "to">) {
  const map = new Map<
    string,
    { id: string; name: string; sales: number; invoiced: number; count: number }
  >();
  for (const inv of salesIn(invoices, p)) {
    const row = map.get(inv.customerId) ?? {
      id: inv.customerId,
      name: inv.customerName,
      sales: 0,
      invoiced: 0,
      count: 0,
    };
    row.sales += netSales(inv);
    row.invoiced += inv.total;
    row.count += 1;
    map.set(inv.customerId, row);
  }
  return [...map.values()].sort((a, b) => b.sales - a.sales);
}
