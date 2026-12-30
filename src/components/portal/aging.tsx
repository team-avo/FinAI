"use client";

import { AGING_BUCKETS, type AgingAmounts, type AgingKey } from "@/lib/portal/statements";
import { cn } from "@/lib/utils";
import { inr } from "./ui";

// Severity runs from "not yet due" to "over 90 days late". Every bar carries
// its label and amount, so colour is never the only cue.
const BAR: Record<AgingKey, string> = {
  current: "bg-chart-sales",
  d1_30: "bg-warning/70",
  d31_60: "bg-warning",
  d61_90: "bg-chart-late",
  d90: "bg-negative",
};

/** Money owed, by how late it is. */
export function AgingBars({ totals, compact }: { totals: AgingAmounts; compact?: boolean }) {
  const max = Math.max(...AGING_BUCKETS.map((b) => totals[b.key]), 1);
  return (
    <ul className={cn("space-y-2.5", compact && "space-y-2")}>
      {AGING_BUCKETS.map((b) => {
        const v = totals[b.key];
        return (
          <li
            key={b.key}
            className="grid grid-cols-[112px_1fr_auto] items-center gap-3 text-[12.5px]"
          >
            <span className="text-fg-muted">{b.label}</span>
            <span className="h-2 overflow-hidden rounded-full bg-bg-subtle">
              <span
                className={cn("block h-full rounded-full", BAR[b.key])}
                style={{ width: v > 0 ? `${Math.max((v / max) * 100, 3)}%` : 0 }}
              />
            </span>
            <span className={cn("text-right tabular-nums", v > 0 ? "text-fg" : "text-fg-subtle")}>
              {inr(v)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
