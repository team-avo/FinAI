"use client";

import { ArrowLeft, FileText, Mail, MapPin, Phone, Wallet } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";
import { downloadCsv } from "@/lib/portal/csv";
import {
  agedReceivables,
  fyLabel,
  invoicesForClient,
  isBilled,
  mergeClients,
  nameKey,
} from "@/lib/portal/statements";
import { AgingBars } from "./aging";
import { invoiceHref } from "./invoice-view";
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
  plural,
  SourceNote,
  StatTile,
  StatusPill,
  Td,
  Th,
  useBooks,
  useClientList,
} from "./ui";

export function ClientView({ id }: { id: string }) {
  const books = useBooks();
  const list = useClientList();

  const data = useMemo(() => {
    if (!books.data || !list.data) return null;
    const client = mergeClients(list.data.clients, books.data.invoices.all).find(
      (c) => c.id === id,
    );
    if (!client) return { client: null } as const;
    const invoices = invoicesForClient(client, books.data.invoices.all).sort((a, b) =>
      b.issueDate.localeCompare(a.issueDate),
    );
    const key = nameKey(client.name);
    const payments = books.data.payments.all
      .filter((p) => p.customerId === client.id || nameKey(p.customerName) === key)
      .sort((a, b) => b.date.localeCompare(a.date));
    return { client, invoices, payments, aging: agedReceivables(invoices).totals } as const;
  }, [books.data, list.data, id]);

  if (books.error || list.error) return <LoadError what="client" />;
  if (!books.data || !data) return <PageSkeleton label="client" />;

  const back = (
    <Link
      href="/clients"
      className="inline-flex items-center gap-1.5 text-[12.5px] text-fg-muted hover:text-fg"
    >
      <ArrowLeft className="h-3.5 w-3.5" /> All clients
    </Link>
  );

  if (!data.client) {
    return (
      <Page>
        {back}
        <Card>
          <EmptyState
            icon={FileText}
            title="Client not found"
            body="This client isn’t in your books any more, or the link is wrong."
          />
        </Card>
      </Page>
    );
  }

  const { client, invoices, payments, aging } = data;
  const t = client.totals;
  const billed = invoices.filter(isBilled);
  const avg = billed.length ? t.invoiced / billed.length : 0;
  const now = new Date();

  const exportCsv = () =>
    downloadCsv(
      `finai-${client.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-invoices.csv`,
      ["Invoice", "Date", "Due", "Status", "Total", "Paid", "Balance"],
      invoices.map((i) => [
        i.number,
        i.issueDate,
        i.dueDate,
        i.status,
        i.total,
        i.amountPaid,
        i.amountDue,
      ]),
    );

  return (
    <Page>
      {back}
      <PageHeader
        eyebrow="Client"
        title={client.name}
        description={
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {client.gstin && <span className="font-mono text-[12px]">GSTIN {client.gstin}</span>}
            {client.email && (
              <span className="inline-flex items-center gap-1">
                <Mail className="h-3.5 w-3.5" /> {client.email}
              </span>
            )}
            {client.phone && (
              <span className="inline-flex items-center gap-1">
                <Phone className="h-3.5 w-3.5" /> {client.phone}
              </span>
            )}
            {client.state && (
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-3.5 w-3.5" /> {client.state}
              </span>
            )}
          </span>
        }
        actions={<ExportButton onClick={exportCsv} disabled={invoices.length === 0} />}
      />

      <section
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        aria-label="Client totals"
      >
        <StatTile
          label={`Billed in ${fyLabel(now)}`}
          value={inr(t.invoiced)}
          sub={plural(t.invoiceCount, "invoice")}
        />
        <StatTile
          label="Received"
          value={inr(t.received)}
          sub={avg ? `Average invoice ${inr(avg)}` : "No invoices yet"}
        />
        <StatTile
          label="Owes you"
          value={inr(t.outstanding)}
          sub={t.lastInvoice ? `Last billed ${fmtDate(t.lastInvoice)}` : "Nothing billed yet"}
        />
        <StatTile
          label="Overdue"
          value={inr(t.overdue)}
          sub={t.overdue > 0 ? "Past the due date" : "Nothing late"}
          tone={t.overdue > 0 ? "bad" : "default"}
        />
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Card title="Invoices" icon={FileText} className="lg:col-span-2">
          {invoices.length === 0 ? (
            <EmptyState
              icon={FileText}
              title="No invoices this year"
              body={`Ask pency.ai on WhatsApp to invoice ${client.name}; it waits in Approvals for your OK.`}
            />
          ) : (
            <DataTable label={`Invoices for ${client.name}`}>
              <thead>
                <tr>
                  <Th>Invoice</Th>
                  <Th>Date</Th>
                  <Th>Status</Th>
                  <Th right>Total</Th>
                  <Th right>Balance</Th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((i) => (
                  <tr key={i.id} className="hover:bg-bg-subtle/50">
                    <Td mono>
                      <Link
                        href={invoiceHref(i.id)}
                        className="font-semibold text-fg underline-offset-2 hover:text-brand hover:underline"
                      >
                        {i.number}
                      </Link>
                    </Td>
                    <Td className="text-fg-muted">
                      {fmtDate(i.issueDate)}
                      <span className="block text-[11.5px] text-fg-subtle">
                        Due {fmtDate(i.dueDate)}
                      </span>
                    </Td>
                    <Td>
                      <StatusPill inv={i} />
                    </Td>
                    <Td right>{inr(i.total)}</Td>
                    <Td right className={i.amountDue > 0 ? "font-semibold" : "text-fg-subtle"}>
                      {inr(i.amountDue)}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          )}
        </Card>

        <div className="space-y-5">
          <Card title="What they owe, by age">
            <AgingBars totals={aging} compact />
          </Card>
          <Card title="Payments received" icon={Wallet}>
            {payments.length === 0 ? (
              <p className="text-[13px] text-fg-muted">
                {books.data._source === "zoho"
                  ? "No payments from this client in the last two months."
                  : "Payments show here once Zoho Books is connected."}
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {payments.slice(0, 8).map((p) => (
                  <li
                    key={p.id}
                    className="flex items-center justify-between gap-3 py-2 text-[13px]"
                  >
                    <span>
                      <span className="block text-fg">{fmtDate(p.date)}</span>
                      <span className="block text-[11.5px] text-fg-subtle">
                        {p.appliedToInvoiceNumber || "Not applied to an invoice"}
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

      <SourceNote source={books.data._source} generatedAt={books.data.generatedAt} />
    </Page>
  );
}
