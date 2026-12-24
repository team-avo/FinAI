"use client";

import { FileText } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import type { InvoiceRecord } from "@/lib/dashboard/types";
import { downloadCsv } from "@/lib/portal/csv";
import { fyLabel, isBilled, isoDay, periodRange } from "@/lib/portal/statements";
import { clientHref } from "./clients-view";
import { invoiceHref } from "./invoice-view";
import {
  Card,
  DataTable,
  EmptyState,
  ExportButton,
  fmtDate,
  inr,
  invoiceStatus,
  LoadError,
  Page,
  PageHeader,
  PageSkeleton,
  PrimaryLink,
  SearchBox,
  Segmented,
  SourceNote,
  StatTile,
  StatusPill,
  Td,
  TextLink,
  Th,
  useBooks,
} from "./ui";

type Tab = "all" | "unpaid" | "overdue" | "paid" | "draft" | "void";

const TAB_TEST: Record<Tab, (i: InvoiceRecord) => boolean> = {
  all: () => true,
  unpaid: (i) => isBilled(i) && i.amountDue > 0,
  overdue: (i) => isBilled(i) && i.amountDue > 0 && i.daysOverdue > 0,
  paid: (i) => i.status === "paid" || (isBilled(i) && i.amountDue <= 0),
  draft: (i) => i.status === "draft",
  void: (i) => i.status === "void",
};

const PAGE = 100;

export function InvoicesView() {
  const books = useBooks();
  const [tab, setTab] = useState<Tab>("all");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);

  const all = useMemo(
    () =>
      [...(books.data?.invoices.all ?? [])].sort((a, b) => b.issueDate.localeCompare(a.issueDate)),
    [books.data],
  );
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter(
      (i) =>
        TAB_TEST[tab](i) &&
        (!q || i.number.toLowerCase().includes(q) || i.customerName.toLowerCase().includes(q)),
    );
  }, [all, tab, query]);

  if (books.error) return <LoadError what="invoices" />;
  if (!books.data) return <PageSkeleton label="invoices" />;

  const now = new Date();
  const month = periodRange("this_month", now);
  const billed = all.filter(isBilled);
  const thisMonth = billed.filter((i) => i.issueDate >= month.from && i.issueDate <= month.to);
  const unpaid = all.filter(TAB_TEST.unpaid);
  const overdue = all.filter(TAB_TEST.overdue);
  const sum = (xs: InvoiceRecord[], f: (i: InvoiceRecord) => number) =>
    xs.reduce((s, i) => s + f(i), 0);
  const count = (t: Tab) => all.filter(TAB_TEST[t]).length;

  const exportCsv = () =>
    downloadCsv(
      `finai-invoices-${isoDay(now)}.csv`,
      [
        "Invoice",
        "Client",
        "Date",
        "Due",
        "Status",
        "Before GST",
        "CGST",
        "SGST",
        "IGST",
        "Total",
        "Paid",
        "Balance",
      ],
      shown.map((i) => [
        i.number,
        i.customerName,
        i.issueDate,
        i.dueDate,
        invoiceStatus(i) === "overdue_calc" ? "overdue" : i.status,
        i.total - i.cgst - i.sgst - i.igst,
        i.cgst,
        i.sgst,
        i.igst,
        i.total,
        i.amountPaid,
        i.amountDue,
      ]),
    );

  return (
    <Page wide>
      <PageHeader
        eyebrow="Sales"
        title="Invoices"
        description={
          <SourceNote source={books.data._source} generatedAt={books.data.generatedAt} />
        }
        actions={<ExportButton onClick={exportCsv} disabled={shown.length === 0} />}
      />

      <section
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        aria-label="Invoices at a glance"
      >
        <StatTile
          label="Raised this month"
          value={inr(sum(thisMonth, (i) => i.total))}
          sub={`${thisMonth.length} invoice${thisMonth.length === 1 ? "" : "s"}`}
          icon={FileText}
        />
        <StatTile
          label="Unpaid"
          value={inr(sum(unpaid, (i) => i.amountDue))}
          sub={`${unpaid.length} invoice${unpaid.length === 1 ? "" : "s"}`}
        />
        <StatTile
          label="Overdue"
          value={inr(sum(overdue, (i) => i.amountDue))}
          sub={overdue.length ? `${overdue.length} past the due date` : "Nothing late"}
          tone={overdue.length ? "bad" : "default"}
        />
        <StatTile
          label={`Collected in ${fyLabel(now)}`}
          value={inr(sum(billed, (i) => i.amountPaid))}
          sub={`Of ${inr(sum(billed, (i) => i.total))} billed`}
        />
      </section>

      {count("draft") > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-brand/40 bg-brand/5 px-5 py-3 text-[13px]">
          <span className="text-fg">
            {count("draft")} draft invoice{count("draft") === 1 ? " is" : "s are"} waiting for your
            approval. Nothing is emailed until you approve.
          </span>
          <TextLink href="/approvals">Review in Approvals →</TextLink>
        </div>
      )}

      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <Segmented
            label="Show"
            value={tab}
            onChange={(t) => {
              setTab(t);
              setLimit(PAGE);
            }}
            options={[
              { value: "all", label: "All", count: all.length },
              { value: "unpaid", label: "Unpaid", count: unpaid.length },
              { value: "overdue", label: "Overdue", count: overdue.length },
              { value: "paid", label: "Paid", count: count("paid") },
              { value: "draft", label: "Awaiting approval", count: count("draft") },
              { value: "void", label: "Void", count: count("void") },
            ]}
          />
          <SearchBox
            value={query}
            onChange={setQuery}
            placeholder="Invoice number or client…"
            label="Search invoices"
          />
        </div>

        {all.length === 0 ? (
          <EmptyState
            icon={FileText}
            title="No invoices this year"
            body="Message pency.ai on WhatsApp, e.g. “Invoice Sharma Textiles ₹45,000 for the March retainer”. It drafts the invoice and waits for your approval."
            action={
              books.data._source === "db" && (
                <PrimaryLink href="/settings?tab=integrations">Connect Zoho Books</PrimaryLink>
              )
            }
          />
        ) : shown.length === 0 ? (
          <p className="py-10 text-center text-[13px] text-fg-muted">No invoices match.</p>
        ) : (
          <>
            <DataTable label="Invoices">
              <thead>
                <tr>
                  <Th>Invoice</Th>
                  <Th>Client</Th>
                  <Th>Date</Th>
                  <Th>Due</Th>
                  <Th>Status</Th>
                  <Th right>Total</Th>
                  <Th right>Balance due</Th>
                </tr>
              </thead>
              <tbody>
                {shown.slice(0, limit).map((i) => (
                  <tr key={i.id} className="hover:bg-bg-subtle/50">
                    <Td mono>
                      <Link
                        href={invoiceHref(i.id)}
                        className="font-semibold text-fg underline-offset-2 hover:text-brand hover:underline"
                      >
                        {i.number}
                      </Link>
                    </Td>
                    <Td>
                      <Link
                        href={clientHref(i.customerId)}
                        className="font-medium text-fg hover:text-brand"
                      >
                        {i.customerName}
                      </Link>
                    </Td>
                    <Td className="text-fg-muted">{fmtDate(i.issueDate)}</Td>
                    <Td className="text-fg-muted">
                      {fmtDate(i.dueDate)}
                      {isBilled(i) && i.amountDue > 0 && i.daysOverdue > 0 && (
                        <span className="block text-[11.5px] text-negative">
                          {i.daysOverdue} days late
                        </span>
                      )}
                    </Td>
                    <Td>
                      <StatusPill inv={i} />
                    </Td>
                    <Td right>{inr(i.total)}</Td>
                    <Td right>
                      {i.status === "draft" ? (
                        <TextLink href="/approvals">Review</TextLink>
                      ) : (
                        <span className={i.amountDue > 0 ? "font-semibold" : "text-fg-subtle"}>
                          {inr(i.amountDue)}
                        </span>
                      )}
                    </Td>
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
