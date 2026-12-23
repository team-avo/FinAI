/**
 * Reporting periods for the super-admin reports: a month, a quarter, a half
 * year or a year of India's financial year (April to March), counted in
 * Indian time, or all time. Shared by the server and the browser.
 *
 *   Q1 Apr–Jun · Q2 Jul–Sep · Q3 Oct–Dec · Q4 Jan–Mar
 *   H1 Apr–Sep · H2 Oct–Mar
 */

export const PERIOD_KINDS = ["month", "quarter", "half", "year", "all"] as const;
export type PeriodKind = (typeof PERIOD_KINDS)[number];

/** How many months each kind covers. */
const MONTHS: Record<Exclude<PeriodKind, "all">, number> = {
  month: 1,
  quarter: 3,
  half: 6,
  year: 12,
};

/** India is UTC+5:30 all year. */
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
/** April, the first month of India's financial year (0-based). */
const FY_START_MONTH = 3;

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const LONG_MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export interface Period {
  kind: PeriodKind;
  /** 0 is the current period, -1 the one before it, and so on. */
  offset: number;
  /** Inclusive start, or null for all time. */
  start: Date | null;
  /** Exclusive end, or null for all time. */
  end: Date | null;
  /** "Q3 FY 2026-27" */
  label: string;
  /** "Oct – Dec 2026", or "" when the label says it all. */
  range: string;
}

/** Months since year 0, so periods can step across years by adding. */
const monthIndex = (year: number, month: number) => year * 12 + month;
const yearOf = (index: number) => Math.floor(index / 12);
const monthOf = (index: number) => ((index % 12) + 12) % 12;

/** Midnight in India on the 1st of that month, as an instant. */
function istMonthStart(index: number): Date {
  return new Date(Date.UTC(yearOf(index), monthOf(index), 1) - IST_OFFSET_MS);
}

/** The year the financial year containing that month started in. */
function fyStartYear(index: number): number {
  return monthOf(index) >= FY_START_MONTH ? yearOf(index) : yearOf(index) - 1;
}

/** "FY 2026-27" */
function fyLabel(startYear: number): string {
  return `FY ${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

/** "Oct – Dec 2026" or "Oct 2026 – Mar 2027". */
function monthRange(first: number, last: number): string {
  const a = MONTH_NAMES[monthOf(first)];
  const b = MONTH_NAMES[monthOf(last)];
  return yearOf(first) === yearOf(last)
    ? `${a} – ${b} ${yearOf(last)}`
    : `${a} ${yearOf(first)} – ${b} ${yearOf(last)}`;
}

/** The month `now` falls in, in Indian time. */
function currentMonth(now: Date): number {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return monthIndex(ist.getUTCFullYear(), ist.getUTCMonth());
}

/**
 * The period of that kind containing `now`, moved `offset` periods back
 * (negative) or forward. Months, quarters and halves line up with the
 * financial year, so a quarter is never Feb–Apr.
 */
export function periodFor(kind: PeriodKind, offset = 0, now: Date = new Date()): Period {
  if (kind === "all") {
    return { kind, offset: 0, start: null, end: null, label: "All time", range: "" };
  }
  const size = MONTHS[kind];
  const month = currentMonth(now);
  // Months into the financial year, then back to the start of this period.
  const intoYear = monthOf(month - FY_START_MONTH);
  const first = month - (intoYear % size) + offset * size;
  const last = first + size - 1;
  const fy = fyStartYear(first);

  let label: string;
  let range = monthRange(first, last);
  if (kind === "month") {
    label = `${LONG_MONTH_NAMES[monthOf(first)]} ${yearOf(first)}`;
    range = "";
  } else if (kind === "quarter") {
    label = `Q${Math.floor(monthOf(first - FY_START_MONTH) / 3) + 1} ${fyLabel(fy)}`;
  } else if (kind === "half") {
    label = `H${monthOf(first - FY_START_MONTH) < 6 ? 1 : 2} ${fyLabel(fy)}`;
  } else {
    label = fyLabel(fy);
  }

  return {
    kind,
    offset,
    start: istMonthStart(first),
    end: istMonthStart(last + 1),
    label,
    range,
  };
}

/** Is this instant inside the period? */
export function inPeriod(period: Pick<Period, "start" | "end">, at: Date): boolean {
  if (period.start && at < period.start) return false;
  if (period.end && at >= period.end) return false;
  return true;
}

/**
 * The 12 months ending with the one `now` falls in, oldest first, as
 * { key: "2026-12", label: "Dec 2026", start, end }.
 */
export function lastTwelveMonths(now: Date = new Date()) {
  const current = currentMonth(now);
  return Array.from({ length: 12 }, (_, i) => {
    const index = current - 11 + i;
    return {
      key: `${yearOf(index)}-${String(monthOf(index) + 1).padStart(2, "0")}`,
      label: `${MONTH_NAMES[monthOf(index)]} ${yearOf(index)}`,
      start: istMonthStart(index),
      end: istMonthStart(index + 1),
    };
  });
}

/** "2026-12" for the Indian-time month an instant falls in. */
export function monthKey(at: Date): string {
  const index = currentMonth(at);
  return `${yearOf(index)}-${String(monthOf(index) + 1).padStart(2, "0")}`;
}
