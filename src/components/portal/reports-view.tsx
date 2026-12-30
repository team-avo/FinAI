"use client";

import { BadgePercent, BarChart3, HandCoins, PieChart, Receipt, Users } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useMemo, useState } from "react";
import { downloadCsv } from "@/lib/portal/csv";
import {
  AGING_BUCKETS,
  agedReceivables,
  expensesByCategory,
  expensesByVendor,
  expensesIn,
  fmtRange,
  gstSummary,
  isoDay,
  monthlySeries,
  PERIOD_KEYS,
  type PeriodKey,
  periodAvailable,
  periodRange,
  profitAndLoss,
  salesByClient,
} from "@/lib/portal/statements";
import { cn } from "@/lib/utils";
import { AgingBars } from "./aging";
import { clientHref } from "./clients-view";
import { LineBars } from "./expenses-view";
import { ChartLegend, SalesChart } from "./sales-chart";
import {
  Card,
  DataTable,
  ExportButton,
  inr,
  LoadError,
  Page,
  PageHeader,
  PageSkeleton,
  plural,
  Segmented,
  SourceNote,
  Td,
  Th,
  useBooks,
} from "./ui";

type ReportKey = "pnl" | "owed" | "clients" | "expenses" | "gst";

const REPORTS: { key: ReportKey; label: string; icon: typeof BarChart3; blurb: string }[] = [
  { key: "pnl", label: "Profit & loss", icon: BarChart3, blurb: "Sales, expenses and what’s left" },
  {
    key: "owed",
    label: "Money owed",
    icon: HandCoins,
    blurb: "Unpaid invoices by how late they are",
  },
  { key: "clients", label: "Sales by client", icon: Users, blurb: "Who you sold the most to" },
  { key: "expenses", label: "Expenses", icon: Receipt, blurb: "Spending by category and vendor" },
  {
    key: "gst",
    label: "GST summary",
    icon: BadgePercent,
    blurb: "GST charged, GST paid, the difference",
  },
];

/** One line of a statement: label on the left, amount on the right. */
function StatementRow({
  label,
  value,
  sub,
  strong,
  indent,
  tone,
}: {
  label: ReactNode;
  value: number;
  sub?: ReactNode;
  strong?: boolean;
  indent?: boolean;
  tone?: "good" | "bad";
}) {
  return (
    <div
      className={cn(
        "flex items-baseline justify-between gap-4 py-2 text-[13.5px]",
        strong ? "border-t border-border font-semibold text-fg" : "text-fg-muted",
        indent && "pl-4",
      )}
    >
      <span className="min-w-0">
        {label}
        {sub && <span className="ml-2 text-[12px] font-normal text-fg-subtle">{sub}</span>}
      </span>
      <span
        className={cn(
          "shrink-0 tabular-nums",
          tone === "good" && "text-brand",
          tone === "bad" && "text-negative",
          !tone && (strong ? "text-fg" : "text-fg"),
        )}
      >
        {inr(value)}
      </span>
    </div>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return (
    <p className="pb-1 pt-4 font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-fg-subtle first:pt-0">
      {children}
    </p>
  );
}

function Footnote({ children }: { children: ReactNode }) {
  return <p className="text-[12px] leading-relaxed text-fg-subtle">{children}</p>;
}

export function ReportsView() {
  const books = useBooks();
  const [report, setReport] = useState<ReportKey>("pnl");
  const [period, setPeriod] = useState<PeriodKey>("this_month");
  const now = useMemo(() => new Date(), []);

  const data = useMemo(() => {
    if (!books.data) return null;
    const invoices = books.data.invoices.all;
    const expenses = books.data.expensesData.all;
    const p = periodRange(period, now);
    const spent = expensesIn(expenses, p);
    return {
      p,
      pl: profitAndLoss(invoices, expenses, p),
      series: monthlySeries(invoices, expenses, now),
      aging: agedReceivables(invoices),
      byClient: salesByClient(invoices, p),
      byCategory: expensesByCategory(spent),
      byVendor: expensesByVendor(spent),
      gst: gstSummary(invoices, expenses, p),
    };
  }, [books.data, period, now]);

  if (books.error) return <LoadError what="reports" />;
  if (!books.data || !data) return <PageSkeleton label="reports" />;

  const { p, pl, series, aging, byClient, byCategory, byVendor, gst } = data;
  const periodLabel = `${p.label} · ${fmtRange(p)}`;
  const file = (name: string) => `finai-${name}-${p.from}-to-${p.to}.csv`;

  const exportCsv = () => {
    switch (report) {
      case "pnl":
        return downloadCsv(
          file("profit-and-loss"),
          ["Line", "Amount"],
          [
            ["Sales (before GST)", pl.sales],
            ...pl.expenseLines.map((l) => [`Expense: ${l.name}`, l.amount]),
            ["Total expenses", pl.totalExpenses],
            ["Net profit", pl.netProfit],
          ],
        );
      case "owed":
        return downloadCsv(
          `finai-money-owed-${isoDay(now)}.csv`,
          ["Client", ...AGING_BUCKETS.map((b) => b.label), "Total"],
          aging.rows.map((r) => [r.name, ...AGING_BUCKETS.map((b) => r[b.key]), r.total]),
        );
      case "clients":
        return downloadCsv(
          file("sales-by-client"),
          ["Client", "Invoices", "Sales before GST", "Including GST"],
          byClient.map((r) => [r.name, r.count, r.sales, r.invoiced]),
        );
      case "expenses":
        return downloadCsv(
          file("expenses"),
          ["Category", "Bills", "Before GST"],
          byCategory.map((l) => [l.name, l.count, l.amount]),
        );
      case "gst":
        return downloadCsv(
          file("gst-summary"),
          ["Line", "Amount"],
          [
            ["CGST charged", gst.cgst],
            ["SGST charged", gst.sgst],
            ["IGST charged", gst.igst],
            ["GST charged on sales", gst.output],
            ["GST paid on bills (input credit)", gst.input],
            ["Difference (estimate)", gst.net],
          ],
        );
    }
  };

  const usesPeriod = report !== "owed";

  return (
    <Page wide>
      <PageHeader
        eyebrow="Insights"
        title="Reports"
        description={
          <SourceNote source={books.data._source} generatedAt={books.data.generatedAt} />
        }
        actions={<ExportButton onClick={exportCsv} />}
      />

      {/* Report picker */}
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-5" role="tablist" aria-label="Reports">
        {REPORTS.map((r) => {
          const on = r.key === report;
          const Icon = r.icon;
          return (
            <button
              key={r.key}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setReport(r.key)}
              className={cn(
                "min-w-0 rounded-2xl border p-3 text-left transition-colors sm:p-3.5",
                on
                  ? "border-brand/50 bg-brand/5 shadow-[0_0_30px_-16px_rgba(37,211,102,0.7)]"
                  : "border-border bg-surface hover:border-border-strong",
              )}
            >
              <span
                className={cn(
                  "flex items-center gap-2 text-[13px] font-semibold sm:text-[13.5px]",
                  on ? "text-brand" : "text-fg",
                )}
              >
                <Icon className="h-4 w-4" /> {r.label}
              </span>
              {/* On a phone the names say enough. */}
              <span className="mt-1 hidden text-[12px] leading-snug text-fg-muted sm:block">
                {r.blurb}
              </span>
            </button>
          );
        })}
      </div>

      {usesPeriod && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[13px] text-fg-muted">{periodLabel}</p>
          <Segmented
            label="Period"
            value={period}
            onChange={setPeriod}
            options={PERIOD_KEYS.map((k) => ({
              value: k,
              label: periodRange(k, now).label.replace(/ \(.*\)$/, ""),
              disabled: !periodAvailable(k, now),
            }))}
          />
        </div>
      )}

      {report === "pnl" && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-5">
          <Card title="Profit and loss statement" className="lg:col-span-2">
            <Heading>Income</Heading>
            <StatementRow
              label="Sales"
              sub={plural(pl.invoiceCount, "invoice")}
              value={pl.sales}
              indent
            />
            <StatementRow label="Total income" value={pl.sales} strong />
            <Heading>Expenses</Heading>
            {pl.expenseLines.length === 0 ? (
              <p className="py-2 pl-4 text-[13px] text-fg-subtle">No bills recorded</p>
            ) : (
              pl.expenseLines.map((l) => (
                <StatementRow
                  key={l.name}
                  label={l.name}
                  sub={plural(l.count, "bill")}
                  value={l.amount}
                  indent
                />
              ))
            )}
            <StatementRow label="Total expenses" value={pl.totalExpenses} strong />
            <div className="mt-3 rounded-xl bg-bg-subtle px-4 py-3">
              <div className="flex items-baseline justify-between gap-4">
                <span className="text-[14px] font-semibold text-fg">
                  Net {pl.netProfit >= 0 ? "profit" : "loss"}
                </span>
                <span
                  className={cn(
                    "text-[20px] font-bold tabular-nums",
                    pl.netProfit >= 0 ? "text-brand" : "text-negative",
                  )}
                >
                  {inr(pl.netProfit)}
                </span>
              </div>
              <p className="mt-0.5 text-[12px] text-fg-muted">
                {pl.marginPct === null
                  ? "No sales in this period"
                  : `${pl.marginPct.toFixed(1)}% of sales`}
              </p>
            </div>
            <div className="mt-4">
              <Footnote>
                Before GST. Drafts waiting for approval and void invoices are left out. Built from
                the invoices and bills in your books, so salaries or journals entered only by your
                accountant won’t show here.
              </Footnote>
            </div>
          </Card>

          <Card
            title="Month by month"
            icon={BarChart3}
            action={<ChartLegend />}
            className="lg:col-span-3"
          >
            <SalesChart data={series} height={240} />
            <div className="mt-4">
              <DataTable label="Sales and expenses by month">
                <thead>
                  <tr>
                    <Th>Month</Th>
                    <Th right>Sales</Th>
                    <Th right>Expenses</Th>
                    <Th right>Profit</Th>
                  </tr>
                </thead>
                <tbody>
                  {[...series].reverse().map((m) => (
                    <tr key={m.key}>
                      <Td>
                        {m.label} {m.key.slice(0, 4)}
                      </Td>
                      <Td right>{inr(m.sales)}</Td>
                      <Td right className="text-fg-muted">
                        {inr(m.expenses)}
                      </Td>
                      <Td right className={cn("font-semibold", m.profit < 0 && "text-negative")}>
                        {inr(m.profit)}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            </div>
          </Card>
        </div>
      )}

      {report === "owed" && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <Card title="By how late" icon={HandCoins}>
            <p className="mb-4 text-[26px] font-bold tabular-nums text-fg">
              {inr(aging.totals.total)}
            </p>
            <AgingBars totals={aging.totals} />
            <div className="mt-4">
              <Footnote>
                Unpaid invoices as of today. Drafts and void invoices aren’t owed.
              </Footnote>
            </div>
          </Card>
          <Card title="By client" className="lg:col-span-2">
            {aging.rows.length === 0 ? (
              <p className="py-8 text-center text-[13px] text-fg-muted">
                Nobody owes you anything right now.
              </p>
            ) : (
              <DataTable label="Money owed by client">
                <thead>
                  <tr>
                    <Th>Client</Th>
                    {AGING_BUCKETS.map((b) => (
                      <Th key={b.key} right>
                        {b.key === "current" ? "Not due" : b.label.replace(" late", "")}
                      </Th>
                    ))}
                    <Th right>Total</Th>
                  </tr>
                </thead>
                <tbody>
                  {aging.rows.map((r) => (
                    <tr key={r.id} className="hover:bg-bg-subtle/50">
                      <Td>
                        <Link
                          href={clientHref(r.id)}
                          className="font-medium text-fg hover:text-brand"
                        >
                          {r.name}
                        </Link>
                      </Td>
                      {AGING_BUCKETS.map((b) => (
                        <Td
                          key={b.key}
                          right
                          className={cn(
                            r[b.key] === 0 && "text-fg-subtle",
                            r[b.key] > 0 && b.key !== "current" && "text-negative",
                          )}
                        >
                          {r[b.key] ? inr(r[b.key]) : "—"}
                        </Td>
                      ))}
                      <Td right className="font-semibold">
                        {inr(r.total)}
                      </Td>
                    </tr>
                  ))}
                  <tr className="font-semibold">
                    <Td>Total</Td>
                    {AGING_BUCKETS.map((b) => (
                      <Td key={b.key} right>
                        {inr(aging.totals[b.key])}
                      </Td>
                    ))}
                    <Td right>{inr(aging.totals.total)}</Td>
                  </tr>
                </tbody>
              </DataTable>
            )}
          </Card>
        </div>
      )}

      {report === "clients" && (
        <Card
          title="Sales by client"
          icon={Users}
          action={<span className="text-fg-muted">Before GST · {inr(pl.sales)}</span>}
        >
          {byClient.length === 0 ? (
            <p className="py-8 text-center text-[13px] text-fg-muted">
              No invoices raised in this period.
            </p>
          ) : (
            <DataTable label="Sales by client">
              <thead>
                <tr>
                  <Th>Client</Th>
                  <Th right>Invoices</Th>
                  <Th right>Sales before GST</Th>
                  <Th right>Including GST</Th>
                  <Th right>Share</Th>
                </tr>
              </thead>
              <tbody>
                {byClient.map((r) => {
                  const share = pl.sales > 0 ? (r.sales / pl.sales) * 100 : 0;
                  return (
                    <tr key={r.id} className="hover:bg-bg-subtle/50">
                      <Td>
                        <Link
                          href={clientHref(r.id)}
                          className="font-medium text-fg hover:text-brand"
                        >
                          {r.name}
                        </Link>
                      </Td>
                      <Td right>{r.count}</Td>
                      <Td right className="font-semibold">
                        {inr(r.sales)}
                      </Td>
                      <Td right className="text-fg-muted">
                        {inr(r.invoiced)}
                      </Td>
                      <Td right>
                        <span className="inline-flex items-center justify-end gap-2">
                          <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-bg-subtle sm:block">
                            <span
                              className="block h-full rounded-full bg-chart-sales"
                              style={{ width: `${share}%` }}
                            />
                          </span>
                          {share.toFixed(1)}%
                        </span>
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </DataTable>
          )}
        </Card>
      )}

      {report === "expenses" && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Card
            title="By category"
            icon={PieChart}
            action={<span className="text-fg-muted">Before GST · {inr(pl.totalExpenses)}</span>}
          >
            <LineBars lines={byCategory} max={10} empty="No bills recorded in this period." />
          </Card>
          <Card
            title="By vendor"
            icon={Receipt}
            action={<span className="text-fg-muted">Including GST</span>}
          >
            <LineBars lines={byVendor} max={10} empty="No bills recorded in this period." />
          </Card>
        </div>
      )}

      {report === "gst" && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Card title="GST summary" icon={BadgePercent}>
            <Heading>Charged on sales</Heading>
            <StatementRow label="CGST" value={gst.cgst} indent />
            <StatementRow label="SGST" value={gst.sgst} indent />
            <StatementRow label="IGST" value={gst.igst} indent />
            <StatementRow
              label="GST charged"
              sub={plural(gst.invoiceCount, "invoice")}
              value={gst.output}
              strong
            />
            <Heading>Paid on bills</Heading>
            <StatementRow
              label="Input tax credit"
              sub={plural(gst.billCount, "bill")}
              value={gst.input}
              indent
            />
            <div className="mt-3 rounded-xl bg-bg-subtle px-4 py-3">
              <div className="flex items-baseline justify-between gap-4">
                <span className="text-[14px] font-semibold text-fg">
                  {gst.net >= 0 ? "Estimated GST to pay" : "Estimated credit carried forward"}
                </span>
                <span className="text-[20px] font-bold tabular-nums text-fg">
                  {inr(Math.abs(gst.net))}
                </span>
              </div>
            </div>
          </Card>
          <Card title="Before you file">
            <ul className="list-disc space-y-2 pl-5 text-[13px] leading-relaxed text-fg-muted">
              <li>
                This is an estimate from the invoices and bills in your books for{" "}
                {p.label.toLowerCase()}.
              </li>
              <li>
                Input credit counts only when your supplier has filed: check it against your GSTR-2B
                before claiming.
              </li>
              <li>Drafts waiting for approval and void invoices are left out.</li>
              <li>
                File your returns from the GST portal’s figures, or share this with your accountant.
              </li>
            </ul>
          </Card>
        </div>
      )}
    </Page>
  );
}
