"use client";

import { Paperclip, Receipt, Store } from "lucide-react";
import { useMemo, useState } from "react";
import type { ExpenseRecord } from "@/lib/dashboard/types";
import { downloadCsv } from "@/lib/portal/csv";
import {
  expensesByCategory,
  expensesByVendor,
  expensesIn,
  isoDay,
  type Line,
  type PeriodKey,
  pctChange,
  periodAvailable,
  periodRange,
} from "@/lib/portal/statements";
import {
  Card,
  DataTable,
  Delta,
  EmptyState,
  ExportButton,
  fmtDate,
  inr,
  LoadError,
  Page,
  PageHeader,
  PageSkeleton,
  SearchBox,
  Segmented,
  SourceNote,
  StatTile,
  Td,
  Th,
  useBooks,
} from "./ui";

type Source = "all" | ExpenseRecord["source"];
const SOURCE_LABEL: Record<ExpenseRecord["source"], string> = {
  whatsapp: "WhatsApp",
  bank_feed: "Bank",
  manual: "Entered",
  email: "Email",
  upload: "Upload",
};
const SOURCE_ORDER: ExpenseRecord["source"][] = [
  "whatsapp",
  "upload",
  "email",
  "bank_feed",
  "manual",
];
const PAGE = 100;

/** Horizontal bars for a ranked list (categories, vendors). */
export function LineBars({
  lines,
  max = 6,
  empty,
}: {
  lines: Line[];
  max?: number;
  empty: string;
}) {
  if (lines.length === 0) return <p className="py-4 text-[13px] text-fg-muted">{empty}</p>;
  const top = lines.slice(0, max);
  const rest = lines.slice(max);
  const rows = rest.length
    ? [
        ...top,
        { name: `${rest.length} more`, amount: rest.reduce((s, l) => s + l.amount, 0), count: 0 },
      ]
    : top;
  const peak = Math.max(...rows.map((l) => l.amount), 1);
  return (
    <ul className="space-y-3">
      {rows.map((l) => (
        <li key={l.name}>
          <div className="flex items-baseline justify-between gap-3 text-[12.5px]">
            <span className="truncate text-fg">{l.name}</span>
            <span className="shrink-0 tabular-nums text-fg">{inr(l.amount)}</span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-bg-subtle">
            <div
              className="h-full rounded-full bg-[#4aa3df]"
              style={{ width: `${Math.max((l.amount / peak) * 100, 2)}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function ExpensesView() {
  const books = useBooks();
  const [period, setPeriod] = useState<PeriodKey>("this_month");
  const [source, setSource] = useState<Source>("all");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);

  const all = useMemo(
    () => [...(books.data?.expensesData.all ?? [])].sort((a, b) => b.date.localeCompare(a.date)),
    [books.data],
  );
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter(
      (e) =>
        (source === "all" || e.source === source) &&
        (!q || e.vendorName.toLowerCase().includes(q) || e.category.toLowerCase().includes(q)),
    );
  }, [all, source, query]);

  if (books.error) return <LoadError what="bills" />;
  if (!books.data) return <PageSkeleton label="bills" />;

  const now = new Date();
  const p = periodRange(period, now);
  const inP = expensesIn(all, p);
  const month = expensesIn(all, periodRange("this_month", now));
  const lastMonth = expensesIn(all, periodRange("last_month", now));
  const total = (xs: ExpenseRecord[]) => xs.reduce((s, e) => s + e.totalAmount, 0);
  const gst = (xs: ExpenseRecord[]) => xs.reduce((s, e) => s + e.taxAmount, 0);
  const noReceipt = month.filter((e) => !e.hasReceipt).length;
  const { payables } = books.data;
  const isZoho = books.data._source === "zoho";

  const exportCsv = () =>
    downloadCsv(
      `finai-bills-${isoDay(now)}.csv`,
      ["Date", "Vendor", "Category", "Before GST", "GST", "Total", "Came in by", "Receipt"],
      shown.map((e) => [
        e.date,
        e.vendorName,
        e.category,
        e.amount,
        e.taxAmount,
        e.totalAmount,
        SOURCE_LABEL[e.source],
        e.hasReceipt ? "Yes" : "No",
      ]),
    );

  return (
    <Page wide>
      <PageHeader
        eyebrow="Purchases"
        title="Bills & expenses"
        description={
          <SourceNote source={books.data._source} generatedAt={books.data.generatedAt} />
        }
        actions={<ExportButton onClick={exportCsv} disabled={shown.length === 0} />}
      />

      <section
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        aria-label="Spending at a glance"
      >
        <StatTile
          label="Spent this month"
          value={inr(total(month))}
          sub={<Delta pct={pctChange(total(month), total(lastMonth))} goodWhenUp={false} />}
          icon={Receipt}
        />
        <StatTile
          label="GST you can claim this month"
          value={inr(gst(month))}
          sub="Input tax on recorded bills"
        />
        <StatTile
          label="Bills recorded this month"
          value={month.length}
          sub={noReceipt ? `${noReceipt} without a receipt` : "All have receipts"}
          tone={noReceipt ? "warn" : "default"}
        />
        <StatTile
          label="Unpaid bills"
          value={isZoho ? inr(payables.totalOpenBills) : "—"}
          sub={
            isZoho
              ? `${payables.openBillsCount} open in Zoho Books`
              : "Shown once Zoho Books is connected"
          }
        />
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold text-fg">Where the money went</h2>
        <Segmented
          label="Period"
          value={period}
          onChange={setPeriod}
          options={(["this_month", "last_month", "this_quarter", "this_fy"] as PeriodKey[]).map(
            (k) => ({
              value: k,
              label: periodRange(k, now).label.replace(/ \(.*\)$/, ""),
              disabled: !periodAvailable(k, now),
            }),
          )}
        />
      </div>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card
          title="By category"
          icon={Receipt}
          action={
            <span className="text-fg-muted">
              Before GST · {inr(inP.reduce((s, e) => s + e.amount, 0))}
            </span>
          }
        >
          <LineBars
            lines={expensesByCategory(inP)}
            empty={`No bills in ${p.label.toLowerCase()}.`}
          />
        </Card>
        <Card
          title="Top vendors"
          icon={Store}
          action={<span className="text-fg-muted">Including GST · {inr(total(inP))}</span>}
        >
          <LineBars lines={expensesByVendor(inP)} empty={`No bills in ${p.label.toLowerCase()}.`} />
        </Card>
      </div>

      <Card title="All bills this year">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <Segmented
            label="Came in by"
            value={source}
            onChange={(s) => {
              setSource(s);
              setLimit(PAGE);
            }}
            options={[
              { value: "all" as Source, label: "All", count: all.length },
              // Only the ways bills actually came in.
              ...SOURCE_ORDER.map((src) => ({
                value: src as Source,
                label: SOURCE_LABEL[src],
                count: all.filter((e) => e.source === src).length,
              })).filter((o) => o.count > 0),
            ]}
          />
          <SearchBox
            value={query}
            onChange={setQuery}
            placeholder="Vendor or category…"
            label="Search bills"
          />
        </div>
        {all.length === 0 ? (
          <EmptyState
            icon={Receipt}
            title="No bills yet"
            body="Send FinAI a photo or PDF of any bill on WhatsApp. It reads the vendor, GSTIN, invoice number and tax, and records it."
          />
        ) : shown.length === 0 ? (
          <p className="py-10 text-center text-[13px] text-fg-muted">No bills match.</p>
        ) : (
          <>
            <DataTable label="Bills and expenses">
              <thead>
                <tr>
                  <Th>Date</Th>
                  <Th>Vendor</Th>
                  <Th>Category</Th>
                  <Th right>Before GST</Th>
                  <Th right>GST</Th>
                  <Th right>Total</Th>
                  <Th>Came in by</Th>
                </tr>
              </thead>
              <tbody>
                {shown.slice(0, limit).map((e) => (
                  <tr key={e.id} className="hover:bg-bg-subtle/50">
                    <Td className="text-fg-muted">{fmtDate(e.date)}</Td>
                    <Td>
                      <span className="inline-flex items-center gap-1.5 font-medium text-fg">
                        {e.vendorName || "Unknown vendor"}
                        {e.hasReceipt && (
                          <Paperclip
                            className="h-3 w-3 text-fg-subtle"
                            aria-label="Receipt attached"
                          />
                        )}
                      </span>
                    </Td>
                    <Td className="text-fg-muted">{e.category || "Uncategorised"}</Td>
                    <Td right>{inr(e.amount)}</Td>
                    <Td right className="text-fg-muted">
                      {inr(e.taxAmount)}
                    </Td>
                    <Td right className="font-semibold">
                      {inr(e.totalAmount)}
                    </Td>
                    <Td className="text-fg-muted">{SOURCE_LABEL[e.source] ?? e.source}</Td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
            {shown.length > limit && (
              <div className="mt-4 text-center">
                <button
                  type="button"
                  onClick={() => setLimit((l) => l + PAGE)}
                  className="rounded-xl border border-border px-4 py-2 text-[12.5px] font-medium text-fg hover:bg-bg-subtle"
                >
                  Show more ({shown.length - limit} left)
                </button>
              </div>
            )}
          </>
        )}
      </Card>
    </Page>
  );
}
