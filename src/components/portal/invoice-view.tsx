"use client";

import { ArrowLeft, Download, ExternalLink, FileText, Wallet } from "lucide-react";
import Link from "next/link";
import { trpc } from "@/lib/trpc/client";
import { clientHref } from "./clients-view";
import {
  Card,
  DataTable,
  EmptyState,
  fmtDate,
  inr,
  LoadError,
  Page,
  PageHeader,
  PageSkeleton,
  StatTile,
  StatusPill,
  Td,
  TextLink,
  Th,
  useSignedOutRedirect,
} from "./ui";

export const invoiceHref = (id: string) => `/invoices/${encodeURIComponent(id)}`;

const pdfHref = (id: string, number: string, download: boolean) =>
  `/api/invoices/${encodeURIComponent(id)}/pdf?name=${encodeURIComponent(number)}${download ? "&download=1" : ""}`;

const button =
  "inline-flex h-9 items-center gap-1.5 rounded-xl border border-border bg-bg-elevated px-3 text-[12.5px] font-medium text-fg hover:bg-bg-subtle";

export function InvoiceView({ id }: { id: string }) {
  const q = trpc.invoices.view.useQuery(
    { id },
    {
      staleTime: 60_000,
      retry: (count, err) => err.data?.code !== "UNAUTHORIZED" && count < 2,
    },
  );
  useSignedOutRedirect(q.error?.data?.code);

  const back = (
    <Link
      href="/invoices"
      className="inline-flex items-center gap-1.5 text-[12.5px] text-fg-muted hover:text-fg"
    >
      <ArrowLeft className="h-3.5 w-3.5" /> All invoices
    </Link>
  );

  if (q.error) return <LoadError what="invoice" />;
  if (q.isLoading) return <PageSkeleton label="invoice" />;

  const inv = q.data;
  if (!inv) {
    return (
      <Page>
        {back}
        <Card>
          <EmptyState
            icon={FileText}
            title="Invoice not found"
            body="This invoice isn’t in your books any more, or the link is wrong."
          />
        </Card>
      </Page>
    );
  }

  const r = inv.record;
  const draft = r.status === "draft";

  return (
    <Page>
      {back}
      <PageHeader
        eyebrow="Invoice"
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span className="font-mono">{r.number}</span>
            <StatusPill inv={r} />
          </span>
        }
        description={
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <Link href={clientHref(r.customerId)} className="font-medium text-fg hover:text-brand">
              {r.customerName}
            </Link>
            {inv.customerGstin && (
              <span className="font-mono text-[12px]">GSTIN {inv.customerGstin}</span>
            )}
            {inv.customerEmail && <span>{inv.customerEmail}</span>}
          </span>
        }
        actions={
          <>
            <a
              href={pdfHref(r.id, r.number, false)}
              target="_blank"
              rel="noopener noreferrer"
              className={button}
            >
              <ExternalLink className="h-3.5 w-3.5" /> Open PDF
            </a>
            <a href={pdfHref(r.id, r.number, true)} className={button}>
              <Download className="h-3.5 w-3.5" /> Download
            </a>
          </>
        }
      />

      {draft && (
        <div className="rounded-2xl border border-border bg-bg-subtle px-5 py-3 text-[13px] text-fg-muted">
          This is a draft pency.ai prepared. It isn’t sent to {r.customerName} until someone approves
          it. <TextLink href="/approvals">Review it in Approvals →</TextLink>
        </div>
      )}

      <section
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        aria-label="Invoice totals"
      >
        <StatTile label="Total" value={inr(r.total)} sub={`Issued ${fmtDate(r.issueDate)}`} />
        <StatTile
          label="Received"
          value={inr(r.amountPaid)}
          sub={
            inv.payments.length
              ? `${inv.payments.length} payment${inv.payments.length === 1 ? "" : "s"}`
              : "No payments yet"
          }
        />
        <StatTile
          label="Balance due"
          value={inr(r.amountDue)}
          sub={draft ? "Not sent yet" : `Due ${fmtDate(r.dueDate)}`}
          tone={r.amountDue > 0 ? "warn" : "default"}
        />
        <StatTile
          label="Days late"
          value={r.daysOverdue > 0 ? String(r.daysOverdue) : "—"}
          sub={r.daysOverdue > 0 ? `Was due ${fmtDate(r.dueDate)}` : "Not late"}
          tone={r.daysOverdue > 0 ? "bad" : "default"}
        />
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Card title="What was billed" icon={FileText} className="lg:col-span-2">
          {inv.lines.length === 0 ? (
            <p className="text-[13px] text-fg-muted">
              The lines aren’t available here. Open the PDF to see them.
            </p>
          ) : (
            <DataTable label={`Lines on ${r.number}`}>
              <thead>
                <tr>
                  <Th>Item</Th>
                  <Th>HSN/SAC</Th>
                  <Th right>Qty</Th>
                  <Th right>Rate</Th>
                  <Th>GST</Th>
                  <Th right>Amount</Th>
                </tr>
              </thead>
              <tbody>
                {inv.lines.map((l, i) => (
                  <tr key={i}>
                    <Td>
                      <span className="font-medium text-fg">{l.name}</span>
                      {l.description && (
                        <span className="block text-[11.5px] text-fg-subtle">{l.description}</span>
                      )}
                    </Td>
                    <Td mono className="text-fg-muted">
                      {l.hsnSac ?? "—"}
                    </Td>
                    <Td right>{l.quantity.toLocaleString("en-IN")}</Td>
                    <Td right>{inr(l.rate, { paise: true })}</Td>
                    <Td className="text-fg-muted">{l.tax ?? "—"}</Td>
                    <Td right>{inr(l.amount, { paise: true })}</Td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          )}

          <dl className="ml-auto mt-4 w-full max-w-xs space-y-1.5 text-[13px]">
            <div className="flex justify-between gap-4">
              <dt className="text-fg-muted">Before GST</dt>
              <dd className="tabular-nums">{inr(inv.subtotal, { paise: true })}</dd>
            </div>
            {inv.taxes.map((t) => (
              <div key={t.name} className="flex justify-between gap-4">
                <dt className="text-fg-muted">{t.name}</dt>
                <dd className="tabular-nums">{inr(t.amount, { paise: true })}</dd>
              </div>
            ))}
            {inv.taxes.length === 0 && (
              <div className="flex justify-between gap-4">
                <dt className="text-fg-muted">GST</dt>
                <dd className="tabular-nums">{inr(0, { paise: true })}</dd>
              </div>
            )}
            <div className="flex justify-between gap-4 border-t border-border pt-2 font-semibold">
              <dt>Total</dt>
              <dd className="tabular-nums">{inr(r.total, { paise: true })}</dd>
            </div>
          </dl>
        </Card>

        <div className="space-y-5">
          <Card title="Details">
            <dl className="space-y-2.5 text-[13px]">
              <Detail label="Invoice date" value={fmtDate(r.issueDate)} />
              <Detail label="Due date" value={fmtDate(r.dueDate)} />
              {inv.placeOfSupply && <Detail label="Place of supply" value={inv.placeOfSupply} />}
              <Detail
                label="GST type"
                value={r.igst > 0 ? "IGST (other state)" : "CGST + SGST (same state)"}
              />
              {inv.reference && <Detail label="Reference" value={inv.reference} />}
              {inv.notes && <Detail label="Notes" value={inv.notes} />}
              {inv.terms && <Detail label="Terms" value={inv.terms} />}
            </dl>
          </Card>

          <Card title="Payments received" icon={Wallet}>
            {inv.payments.length === 0 ? (
              <p className="text-[13px] text-fg-muted">
                {inv.source === "zoho"
                  ? "No payments recorded against this invoice yet."
                  : "Payments show here once Zoho Books is connected."}
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {inv.payments.map((p) => (
                  <li
                    key={`${p.date}-${p.amount}-${p.reference ?? ""}`}
                    className="flex items-center justify-between gap-3 py-2 text-[13px]"
                  >
                    <span>
                      <span className="block text-fg">{fmtDate(p.date)}</span>
                      <span className="block text-[11.5px] text-fg-subtle">
                        {[p.mode, p.reference].filter(Boolean).join(" · ") || "Payment"}
                      </span>
                    </span>
                    <span className="font-semibold tabular-nums text-brand">{inr(p.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      <p className="text-[12px] text-fg-subtle">
        {inv.source === "zoho" ? "From Zoho Books" : "From what pency.ai has recorded"}
      </p>
    </Page>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="text-right text-fg">{value}</dd>
    </div>
  );
}
