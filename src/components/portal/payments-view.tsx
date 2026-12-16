"use client";

import { Wallet } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import type { PaymentRecord } from "@/lib/dashboard/types";
import { downloadCsv } from "@/lib/portal/csv";
import { isoDay, periodRange } from "@/lib/portal/statements";
import { clientHref } from "./clients-view";
import {
  Card,
  DataTable,
  EmptyState,
  ExportButton,
  fmtDate,
  inr,
  LoadError,
  Page,
  PageHeader,
  PageSkeleton,
  PrimaryLink,
  plural,
  SearchBox,
  SourceNote,
  StatTile,
  Td,
  Th,
  useBooks,
} from "./ui";

const METHOD: Record<PaymentRecord["method"], string> = {
  bank_transfer: "Bank transfer",
  upi: "UPI",
  cheque: "Cheque",
  cash: "Cash",
};

export function PaymentsView() {
  const books = useBooks();
  const [query, setQuery] = useState("");
  const all = useMemo(
    () => [...(books.data?.payments.all ?? [])].sort((a, b) => b.date.localeCompare(a.date)),
    [books.data],
  );
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter(
      (p) =>
        !q ||
        p.customerName.toLowerCase().includes(q) ||
        p.appliedToInvoiceNumber?.toLowerCase().includes(q),
    );
  }, [all, query]);

  if (books.error) return <LoadError what="payments" />;
  if (!books.data) return <PageSkeleton label="payments" />;

  const now = new Date();
  const month = periodRange("this_month", now);
  const last = periodRange("last_month", now);
  const inRange = (p: PaymentRecord, r: { from: string; to: string }) =>
    p.date.slice(0, 10) >= r.from && p.date.slice(0, 10) <= r.to;
  const thisMonth = all.filter((p) => inRange(p, month));
  const lastMonth = all.filter((p) => inRange(p, last));
  const total = (xs: PaymentRecord[]) => xs.reduce((s, p) => s + p.amount, 0);
  const payers = new Map<string, number>();
  for (const p of thisMonth)
    payers.set(p.customerName, (payers.get(p.customerName) ?? 0) + p.amount);
  const topPayer = [...payers.entries()].sort((a, b) => b[1] - a[1])[0];
  const isZoho = books.data._source === "zoho";

  const exportCsv = () =>
    downloadCsv(
      `finai-payments-${isoDay(now)}.csv`,
      ["Date", "Client", "Invoice", "Method", "Amount"],
      shown.map((p) => [
        p.date,
        p.customerName,
        p.appliedToInvoiceNumber,
        METHOD[p.method] ?? p.method,
        p.amount,
      ]),
    );

  return (
    <Page wide>
      <PageHeader
        eyebrow="Sales"
        title="Payments received"
        description={
          <SourceNote source={books.data._source} generatedAt={books.data.generatedAt} />
        }
        actions={<ExportButton onClick={exportCsv} disabled={shown.length === 0} />}
      />

      <section
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        aria-label="Payments at a glance"
      >
        <StatTile
          label="Received this month"
          value={inr(total(thisMonth))}
          sub={plural(thisMonth.length, "payment")}
          icon={Wallet}
        />
        <StatTile
          label="Received last month"
          value={inr(total(lastMonth))}
          sub={plural(lastMonth.length, "payment")}
        />
        <StatTile
          label="Biggest payer this month"
          value={topPayer ? inr(topPayer[1]) : "—"}
          sub={topPayer ? topPayer[0] : "No payments yet this month"}
        />
        <StatTile
          label="Still owed to you"
          value={inr(books.data.invoices.all.reduce((s, i) => s + i.amountDue, 0))}
          sub={
            <Link href="/invoices" className="font-medium text-brand hover:underline">
              See unpaid invoices
            </Link>
          }
        />
      </section>

      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-[12.5px] text-fg-muted">
            {isZoho
              ? `Payments recorded in Zoho Books since ${fmtDate(last.from)}.`
              : "Payments recorded against your invoices."}
          </p>
          <SearchBox
            value={query}
            onChange={setQuery}
            placeholder="Client or invoice…"
            label="Search payments"
          />
        </div>
        {all.length === 0 ? (
          <EmptyState
            icon={Wallet}
            title={isZoho ? "No payments since last month" : "Payments come from Zoho Books"}
            body={
              isZoho
                ? "When you record a payment against an invoice in Zoho Books, it shows up here."
                : "Connect Zoho Books and every payment you record there shows up here, matched to its invoice and client."
            }
            action={
              !isZoho && (
                <PrimaryLink href="/settings?tab=integrations">Connect Zoho Books</PrimaryLink>
              )
            }
          />
        ) : shown.length === 0 ? (
          <p className="py-10 text-center text-[13px] text-fg-muted">No payments match.</p>
        ) : (
          <DataTable label="Payments received">
            <thead>
              <tr>
                <Th>Date</Th>
                <Th>Client</Th>
                <Th>Invoice</Th>
                <Th>Method</Th>
                <Th right>Amount</Th>
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => (
                <tr key={p.id} className="hover:bg-bg-subtle/50">
                  <Td className="text-fg-muted">{fmtDate(p.date)}</Td>
                  <Td>
                    <Link
                      href={clientHref(p.customerId)}
                      className="font-medium text-fg hover:text-brand"
                    >
                      {p.customerName}
                    </Link>
                  </Td>
                  <Td mono>{p.appliedToInvoiceNumber || "—"}</Td>
                  <Td className="text-fg-muted">{METHOD[p.method] ?? p.method}</Td>
                  <Td right className="font-semibold text-brand">
                    {inr(p.amount)}
                  </Td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Card>
    </Page>
  );
}
