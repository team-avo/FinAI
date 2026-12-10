/**
 * Report periods, worked out on plain calendar dates ("YYYY-MM-DD") in India
 * time. Ranges are inclusive at both ends.
 */

export interface DateRange {
  from: string;
  to: string;
}

export const BANK_PERIODS = [
  "today",
  "yesterday",
  "this_week",
  "last_week",
  "this_month",
  "last_month",
  "this_year",
  "custom",
] as const;
export type BankPeriod = (typeof BANK_PERIODS)[number];

export interface ResolvedPeriod {
  range: DateRange;
  /** Shown to the user, e.g. "This week (7–11 Dec 2026)". */
  label: string;
  /** The period to compare with. Absent for a year or a custom range. */
  previous?: { range: DateRange; label: string };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Today's date in India. */
export function indiaDate(now: Date = new Date()): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
}

export function isCalendarDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = parse(s);
  return !Number.isNaN(d.getTime()) && fmt(d) === s;
}

function parse(s: string): Date {
  return new Date(`${s}T00:00:00Z`);
}
function fmt(d: Date): string {
  return d.toISOString().slice(0, 10);
}
export function addDays(s: string, days: number): string {
  const d = parse(s);
  d.setUTCDate(d.getUTCDate() + days);
  return fmt(d);
}
function monthStart(s: string, monthsBack = 0): string {
  const d = parse(s);
  return fmt(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - monthsBack, 1)));
}
function monthEnd(s: string): string {
  const d = parse(s);
  return fmt(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
}
/** Monday of the week that contains `s`. */
function weekStart(s: string): string {
  const day = parse(s).getUTCDay(); // 0 = Sunday
  return addDays(s, -((day + 6) % 7));
}
/** 1 April that starts India's financial year containing `s`. */
export function financialYearStart(s: string): string {
  const d = parse(s);
  const year = d.getUTCMonth() < 3 ? d.getUTCFullYear() - 1 : d.getUTCFullYear();
  return `${year}-04-01`;
}
export function daysBetween(range: DateRange): number {
  return Math.round((parse(range.to).getTime() - parse(range.from).getTime()) / 86_400_000) + 1;
}

const dayMonthYear = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const dayMonth = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const monthYear = new Intl.DateTimeFormat("en-IN", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/** "10 Dec 2026" */
export function formatDay(s: string): string {
  return dayMonthYear.format(parse(s));
}

/** "7–11 Dec 2026", "28 Nov–4 Dec 2026", or "10 Dec 2026" for one day. */
export function formatRange(r: DateRange): string {
  if (r.from === r.to) return formatDay(r.from);
  const sameYear = r.from.slice(0, 4) === r.to.slice(0, 4);
  const sameMonth = sameYear && r.from.slice(5, 7) === r.to.slice(5, 7);
  const start = sameMonth
    ? String(parse(r.from).getUTCDate())
    : sameYear
      ? dayMonth.format(parse(r.from))
      : formatDay(r.from);
  return `${start}–${formatDay(r.to)}`;
}

/** The same number of days, ending the day before `r` starts. */
function before(r: DateRange): DateRange {
  const to = addDays(r.from, -1);
  return { from: addDays(to, -(daysBetween(r) - 1)), to };
}

function withPrevious(range: DateRange, label: string, previous: DateRange): ResolvedPeriod {
  return { range, label, previous: { range: previous, label: formatRange(previous) } };
}

/**
 * The dates a report covers. Periods still running ("this week", "this month")
 * end today and are compared with the same stretch of the period before, e.g.
 * 1–11 Dec against 1–11 Nov.
 */
export function resolvePeriod(
  period: BankPeriod,
  today: string,
  custom?: { from?: string; to?: string },
): ResolvedPeriod {
  switch (period) {
    case "today": {
      const r = { from: today, to: today };
      return withPrevious(r, `Today (${formatDay(today)})`, before(r));
    }
    case "yesterday": {
      const y = addDays(today, -1);
      const r = { from: y, to: y };
      return withPrevious(r, `Yesterday (${formatDay(y)})`, before(r));
    }
    case "this_week": {
      const r = { from: weekStart(today), to: today };
      return withPrevious(r, `This week (${formatRange(r)})`, {
        from: addDays(r.from, -7),
        to: addDays(today, -7),
      });
    }
    case "last_week": {
      const from = addDays(weekStart(today), -7);
      const r = { from, to: addDays(from, 6) };
      return withPrevious(r, `Last week (${formatRange(r)})`, before(r));
    }
    case "this_month": {
      const r = { from: monthStart(today), to: today };
      const prevFrom = monthStart(today, 1);
      const prevEnd = monthEnd(prevFrom);
      const sameDay = addDays(prevFrom, daysBetween(r) - 1);
      const prev = { from: prevFrom, to: sameDay < prevEnd ? sameDay : prevEnd };
      return withPrevious(r, `${monthYear.format(parse(today))} so far (${formatRange(r)})`, prev);
    }
    case "last_month": {
      const from = monthStart(today, 1);
      const r = { from, to: monthEnd(from) };
      const prevFrom = monthStart(today, 2);
      return withPrevious(r, `Last month (${monthYear.format(parse(from))})`, {
        from: prevFrom,
        to: monthEnd(prevFrom),
      });
    }
    case "this_year": {
      const r = { from: financialYearStart(today), to: today };
      return { range: r, label: `This financial year so far (${formatRange(r)})` };
    }
    case "custom": {
      const from = custom?.from ?? "";
      const to = custom?.to ?? from;
      if (!isCalendarDate(from) || !isCalendarDate(to)) {
        throw new RangeError("A custom period needs from and to dates as YYYY-MM-DD.");
      }
      const r = from <= to ? { from, to } : { from: to, to: from };
      return { range: r, label: formatRange(r) };
    }
  }
}
