import type { PlanId } from "@/lib/signups/rules";

/**
 * Sorting, durations and CSV for the super-admin customers report. Plain
 * functions, so they're tested apart from the page.
 */

export type SortKey = "name" | "plan" | "since" | "members" | "revenue" | "lifetime";
export type Dir = "asc" | "desc";
export type Sort = { key: SortKey; dir: Dir };

/** What sorting needs from a report row. */
export interface SortableRow {
  name: string;
  plan: PlanId | null;
  since: Date;
  members: number;
  revenue: number;
  lifetime: number;
}

const PLAN_RANK: Record<PlanId, number> = { basic: 1, pro: 2, exclusive: 3 };
const byName = (x: SortableRow, y: SortableRow) =>
  x.name.localeCompare(y.name, "en-IN", { sensitivity: "base", numeric: true });

/** Sorted by the key, ties A–Z by name; companies with no plan always last on Plan. */
export function sortRows<T extends SortableRow>(rows: readonly T[], { key, dir }: Sort): T[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((x, y) => {
    let c: number;
    if (key === "plan") {
      if (!x.plan || !y.plan) {
        if (x.plan !== y.plan) return x.plan ? -1 : 1;
        c = 0;
      } else {
        c = sign * (PLAN_RANK[x.plan] - PLAN_RANK[y.plan]);
      }
    } else if (key === "name") {
      c = sign * byName(x, y);
    } else if (key === "since") {
      c = sign * (x.since.getTime() - y.since.getTime());
    } else {
      c = sign * (x[key] - y[key]);
    }
    return c || byName(x, y);
  });
}

/** "12 days", "3 months", "1 yr 2 mo": how long a company has been with FinAI. */
export function tenure(since: Date, now: Date = new Date()): string {
  const days = Math.floor((now.getTime() - since.getTime()) / 86_400_000);
  if (days < 1) return "Today";
  if (days < 31) return `${days} day${days === 1 ? "" : "s"}`;
  const months = Math.floor(days / 30.44);
  if (months < 12) return `${months} month${months === 1 ? "" : "s"}`;
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return `${years} yr${rest ? ` ${rest} mo` : ""}`;
}

/**
 * One CSV cell, quoted where needed. Text that a spreadsheet would run as a
 * formula (company names come from a public sign-up form) gets a leading '.
 */
export function csvCell(value: string | number | null | undefined): string {
  if (value == null) return "";
  let s = String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
