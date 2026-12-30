"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  type TooltipContentProps,
  XAxis,
  YAxis,
} from "recharts";
import type { MonthPoint } from "@/lib/portal/statements";
import { inr } from "./ui";

// Set per theme in globals.css, and checked with the dataviz palette validator
// against each theme's card (#111b21 dark, #ffffff light).
export const SALES_COLOR = "var(--color-chart-sales)";
export const EXPENSE_COLOR = "var(--color-chart-expense)";

const tick = { fontSize: 11, fill: "var(--color-fg-subtle)", fontFamily: "var(--font-mono)" };

function ChartTooltip({ active, payload, label }: Partial<TooltipContentProps<number, string>>) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload as MonthPoint;
  return (
    <div className="rounded-xl border border-border-strong bg-bg-elevated px-3 py-2 text-[12px] shadow-xl">
      <p className="mb-1 font-semibold text-fg">{label}</p>
      <Row color={SALES_COLOR} label="Sales" value={p.sales} />
      <Row color={EXPENSE_COLOR} label="Expenses" value={p.expenses} />
      <p className="mt-1 flex justify-between gap-6 border-t border-border pt-1 text-fg-muted">
        Profit <span className="font-semibold tabular-nums text-fg">{inr(p.profit)}</span>
      </p>
    </div>
  );
}

function Row({ color, label, value }: { color: string; label: string; value: number }) {
  return (
    <p className="flex items-center justify-between gap-6 text-fg-muted">
      <span className="inline-flex items-center gap-1.5">
        <span className="h-2 w-2 rounded-sm" style={{ background: color }} aria-hidden />
        {label}
      </span>
      <span className="tabular-nums text-fg">{inr(value)}</span>
    </p>
  );
}

export function ChartLegend() {
  return (
    <div className="flex items-center gap-4 text-[12px] text-fg-muted">
      <span className="inline-flex items-center gap-1.5">
        <span className="h-2.5 w-2.5 rounded-sm" style={{ background: SALES_COLOR }} aria-hidden />
        Sales
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          className="h-2.5 w-2.5 rounded-sm"
          style={{ background: EXPENSE_COLOR }}
          aria-hidden
        />
        Expenses
      </span>
    </div>
  );
}

/** Round axis steps (₹50K, ₹1L, ₹2.5L…) up to just above the biggest bar. */
export function niceTicks(max: number, intervals = 4): number[] {
  if (!(max > 0)) return [0];
  const raw = max / intervals;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const top = Math.ceil(max / step) * step;
  return Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
}

/** Sales vs expenses (before GST) by month. */
export function SalesChart({ data, height = 220 }: { data: MonthPoint[]; height?: number }) {
  const ticks = niceTicks(Math.max(...data.flatMap((m) => [m.sales, m.expenses]), 0));
  return (
    <div
      role="img"
      aria-label={`Sales and expenses by month: ${data
        .map((m) => `${m.label} sales ${inr(m.sales)}, expenses ${inr(m.expenses)}`)
        .join("; ")}`}
    >
      <ResponsiveContainer width="100%" height={height}>
        <BarChart
          data={data}
          barGap={2}
          barCategoryGap="28%"
          margin={{ top: 6, right: 4, left: 0, bottom: 0 }}
        >
          <CartesianGrid vertical={false} stroke="rgba(134,150,160,0.12)" />
          <XAxis dataKey="label" tick={tick} axisLine={false} tickLine={false} />
          <YAxis
            tick={tick}
            axisLine={false}
            tickLine={false}
            width={56}
            ticks={ticks}
            domain={[0, ticks[ticks.length - 1]]}
            tickFormatter={(v: number) => inr(v, { compact: true })}
          />
          <Tooltip content={<ChartTooltip />} cursor={{ fill: "rgba(134,150,160,0.08)" }} />
          <Bar
            dataKey="sales"
            name="Sales"
            fill={SALES_COLOR}
            radius={[4, 4, 0, 0]}
            maxBarSize={22}
          />
          <Bar
            dataKey="expenses"
            name="Expenses"
            fill={EXPENSE_COLOR}
            radius={[4, 4, 0, 0]}
            maxBarSize={22}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
