"use client";

import { ArrowDown, ArrowUp, Users } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { downloadCsv } from "@/lib/portal/csv";
import { type ClientRow, fyLabel, mergeClients } from "@/lib/portal/statements";
import { cn } from "@/lib/utils";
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
  SearchBox,
  Segmented,
  SourceNote,
  StatTile,
  Td,
  Th,
  useBooks,
  useClientList,
} from "./ui";

type Filter = "all" | "owes" | "overdue";
type SortKey = "name" | "invoiced" | "outstanding" | "lastInvoice";

export const clientHref = (id: string) => `/clients/${encodeURIComponent(id)}`;

export function ClientsView() {
  const books = useBooks();
  const list = useClientList();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({
    key: "outstanding",
    desc: true,
  });

  const rows = useMemo(
    () => (books.data && list.data ? mergeClients(list.data.clients, books.data.invoices.all) : []),
    [books.data, list.data],
  );

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = rows.filter((r) => {
      if (filter === "owes" && r.totals.outstanding <= 0) return false;
      if (filter === "overdue" && r.totals.overdue <= 0) return false;
      if (!q) return true;
      return [r.name, r.company, r.gstin, r.email, r.phone, r.state].some((v) =>
        v?.toLowerCase().includes(q),
      );
    });
    const value = (r: ClientRow): string | number =>
      sort.key === "name"
        ? r.name.toLowerCase()
        : sort.key === "lastInvoice"
          ? (r.totals.lastInvoice ?? "")
          : r.totals[sort.key];
    return filtered.sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      const cmp = va < vb ? -1 : va > vb ? 1 : 0;
      // Ties always read A to Z.
      return (sort.desc ? -cmp : cmp) || a.name.localeCompare(b.name);
    });
  }, [rows, filter, query, sort]);

  if (books.error || list.error) return <LoadError what="clients" />;
  if (!books.data || !list.data) return <PageSkeleton label="clients" />;

  const now = new Date();
  const owed = rows.reduce((s, r) => s + r.totals.outstanding, 0);
  const overdue = rows.reduce((s, r) => s + r.totals.overdue, 0);
  const billed = rows.reduce((s, r) => s + r.totals.invoiced, 0);
  const owing = rows.filter((r) => r.totals.outstanding > 0).length;
  const late = rows.filter((r) => r.totals.overdue > 0).length;
  const top = [...rows].sort((a, b) => b.totals.invoiced - a.totals.invoiced)[0];

  const exportCsv = () =>
    downloadCsv(
      `finai-clients-${now.toISOString().slice(0, 10)}.csv`,
      [
        "Client",
        "GSTIN",
        "Email",
        "Phone",
        "State",
        "Invoices",
        "Billed",
        "Received",
        "Owed",
        "Overdue",
        "Last invoice",
      ],
      shown.map((r) => [
        r.name,
        r.gstin,
        r.email,
        r.phone,
        r.state,
        r.totals.invoiceCount,
        r.totals.invoiced,
        r.totals.received,
        r.totals.outstanding,
        r.totals.overdue,
        r.totals.lastInvoice,
      ]),
    );

  const header = (key: SortKey, label: string, right?: boolean) => (
    <Th right={right}>
      <button
        type="button"
        onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key !== "name" }))}
        className={cn(
          "inline-flex items-center gap-1 uppercase hover:text-fg",
          sort.key === key && "text-fg",
        )}
        aria-label={`Sort by ${label}`}
      >
        {label}
        {sort.key === key &&
          (sort.desc ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />)}
      </button>
    </Th>
  );

  return (
    <Page wide>
      <PageHeader
        eyebrow="Sales"
        title="Clients"
        description={
          <SourceNote source={books.data._source} generatedAt={books.data.generatedAt} />
        }
        actions={<ExportButton onClick={exportCsv} disabled={shown.length === 0} />}
      />

      <section
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        aria-label="Clients at a glance"
      >
        <StatTile
          label="Clients"
          value={rows.length}
          sub={top && top.totals.invoiced > 0 ? `Biggest: ${top.name}` : "Everyone you bill"}
          icon={Users}
        />
        <StatTile label={`Billed in ${fyLabel(now)}`} value={inr(billed)} sub="Including GST" />
        <StatTile
          label="Money owed to you"
          value={inr(owed)}
          sub={`${owing} client${owing === 1 ? "" : "s"} with unpaid invoices`}
        />
        <StatTile
          label="Overdue"
          value={inr(overdue)}
          sub={late ? `${late} client${late === 1 ? "" : "s"} paying late` : "Nobody is late"}
          tone={overdue > 0 ? "bad" : "default"}
        />
      </section>

      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <Segmented
            label="Show"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "All", count: rows.length },
              { value: "owes", label: "Owe you", count: owing },
              { value: "overdue", label: "Overdue", count: late },
            ]}
          />
          <SearchBox
            value={query}
            onChange={setQuery}
            placeholder="Search name, GSTIN, email…"
            label="Search clients"
          />
        </div>

        {rows.length === 0 ? (
          <EmptyState
            icon={Users}
            title="No clients yet"
            body={
              books.data._source === "zoho"
                ? "Clients you add in Zoho Books, or invoice through pency.ai on WhatsApp, show up here."
                : "Clients appear here when you invoice them through pency.ai on WhatsApp. Connect Zoho Books to bring in everyone you already bill."
            }
            action={
              books.data._source === "db" && (
                <PrimaryLink href="/settings?tab=integrations">Connect Zoho Books</PrimaryLink>
              )
            }
          />
        ) : shown.length === 0 ? (
          <p className="py-10 text-center text-[13px] text-fg-muted">No clients match.</p>
        ) : (
          <DataTable label="Clients">
            <thead>
              <tr>
                {header("name", "Client")}
                <Th>State</Th>
                <Th right>Invoices</Th>
                {header("invoiced", "Billed", true)}
                <Th right>Received</Th>
                {header("outstanding", "Owed", true)}
                {header("lastInvoice", "Last invoice", true)}
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className="hover:bg-bg-subtle/50">
                  <Td>
                    <Link href={clientHref(r.id)} className="group block min-w-0">
                      <span className="block truncate font-medium text-fg group-hover:text-brand">
                        {r.name}
                      </span>
                      <span className="block truncate text-[11.5px] text-fg-subtle">
                        {[r.gstin, r.email].filter(Boolean).join(" · ") ||
                          "No GSTIN or email on file"}
                      </span>
                    </Link>
                  </Td>
                  <Td className="text-fg-muted">{r.state || "—"}</Td>
                  <Td right>{r.totals.invoiceCount}</Td>
                  <Td right>{inr(r.totals.invoiced)}</Td>
                  <Td right className="text-fg-muted">
                    {inr(r.totals.received)}
                  </Td>
                  <Td right>
                    <span
                      className={cn(
                        r.totals.outstanding > 0 ? "font-semibold text-fg" : "text-fg-subtle",
                      )}
                    >
                      {inr(r.totals.outstanding)}
                    </span>
                    {r.totals.overdue > 0 && (
                      <span className="block text-[11.5px] text-negative">
                        {inr(r.totals.overdue)} overdue
                      </span>
                    )}
                  </Td>
                  <Td right className="text-fg-muted">
                    {fmtDate(r.totals.lastInvoice)}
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
