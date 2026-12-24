"use client";

import { BookOpen, ChevronDown, ChevronRight, Clock, Plus, Sparkles, Wallet } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import type { JournalRow, PendingJournal } from "@/lib/journals/portal";
import { downloadCsv } from "@/lib/portal/csv";
import { isoDay } from "@/lib/portal/statements";
import { trpc } from "@/lib/trpc/client";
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
  plural,
  SearchBox,
  Segmented,
  SourceNote,
  StatTile,
  Td,
  TextLink,
  Th,
  timeAgo,
  useSignedOutRedirect,
} from "./ui";

type Tab = "all" | "finai";
const PAGE = 50;

const retry = (count: number, err: { data?: { code?: string } | null }) =>
  err.data?.code !== "UNAUTHORIZED" && count < 2;

export function JournalsView() {
  const list = trpc.journals.list.useQuery(undefined, { staleTime: 60_000, retry });
  const balances = trpc.journals.balances.useQuery(undefined, { staleTime: 60_000, retry });
  useSignedOutRedirect(list.error?.data?.code);

  const [tab, setTab] = useState<Tab>("all");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE);

  const journals = list.data?.journals ?? [];
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return journals.filter(
      (j) =>
        (tab === "all" || j.byFinai) &&
        (!q ||
          j.narration.toLowerCase().includes(q) ||
          (j.number ?? "").toLowerCase().includes(q) ||
          (j.reference ?? "").toLowerCase().includes(q)),
    );
  }, [journals, tab, query]);

  if (list.error) return <LoadError what="journals" />;
  if (!list.data) return <PageSkeleton label="journals" />;

  const { pending, source } = list.data;
  const byFinai = journals.filter((j) => j.byFinai);
  const month = isoDay(new Date()).slice(0, 7);
  const thisMonth = journals.filter((j) => j.date.startsWith(month));

  const exportCsv = () =>
    downloadCsv(
      `finai-journals-${isoDay(new Date())}.csv`,
      ["Date", "Journal", "Narration", "Reference", "Amount", "Posted by pency.ai"],
      shown.map((j) => [
        j.date,
        j.number ?? "",
        j.narration,
        j.reference ?? "",
        j.total,
        j.byFinai ? "yes" : "no",
      ]),
    );

  return (
    <Page>
      <PageHeader
        eyebrow="Books"
        title="Journals"
        description={
          source === "zoho"
            ? "Manual journal entries in Zoho Books, including the ones pency.ai posted after you said yes on WhatsApp."
            : "Journal entries in pency.ai’s books, including the ones pency.ai posted after you said yes on WhatsApp."
        }
        actions={
          <>
            <ExportButton onClick={exportCsv} disabled={shown.length === 0} />
            <PrimaryLink href="/journals/new">
              <Plus className="h-3.5 w-3.5" />
              New journal
            </PrimaryLink>
          </>
        }
      />

      <section
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        aria-label="Journals at a glance"
      >
        <StatTile
          label="Journals"
          value={journals.length}
          sub={source === "zoho" ? "In Zoho Books" : "In pency.ai’s books"}
          icon={BookOpen}
        />
        <StatTile
          label="Posted by pency.ai"
          value={byFinai.length}
          sub={byFinai[0] ? `Latest ${fmtDate(byFinai[0].date)}` : "None yet"}
          icon={Sparkles}
          tone="brand"
        />
        <StatTile
          label="This month"
          value={thisMonth.length}
          sub={inr(thisMonth.reduce((s, j) => s + j.total, 0))}
        />
        <StatTile
          label="Waiting for your OK"
          value={pending.length}
          sub={pending.length ? "Approve in Approvals" : "Nothing waiting"}
          icon={Clock}
          tone={pending.length ? "warn" : "default"}
        />
      </section>

      {pending.length > 0 && (
        <Card
          title="Waiting for your OK"
          icon={Clock}
          action={<TextLink href="/approvals">Review in Approvals →</TextLink>}
        >
          <ul className="divide-y divide-border">
            {pending.map((p) => (
              <PendingItem key={p.approvalId} p={p} />
            ))}
          </ul>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <Segmented
              label="Show"
              value={tab}
              onChange={(t) => {
                setTab(t);
                setLimit(PAGE);
              }}
              options={[
                { value: "all", label: "All", count: journals.length },
                { value: "finai", label: "Posted by pency.ai", count: byFinai.length },
              ]}
            />
            <SearchBox
              value={query}
              onChange={setQuery}
              placeholder="Narration, number or reference…"
              label="Search journals"
            />
          </div>

          {journals.length === 0 ? (
            <EmptyState
              icon={BookOpen}
              title="No journal entries yet"
              body="Write one here, or tell pency.ai on WhatsApp, e.g. “Paid ₹275 for Uber rides from the Uber wallet”. Either way you see the entry and the balances before it’s posted."
              action={<PrimaryLink href="/journals/new">New journal</PrimaryLink>}
            />
          ) : shown.length === 0 ? (
            <p className="py-10 text-center text-[13px] text-fg-muted">No journals match.</p>
          ) : (
            <>
              <DataTable label="Journals">
                <thead>
                  <tr>
                    <Th className="w-6" />
                    <Th>Date</Th>
                    <Th>Narration</Th>
                    <Th>Journal</Th>
                    <Th right>Amount</Th>
                  </tr>
                </thead>
                <tbody>
                  {shown.slice(0, limit).map((j) => (
                    <JournalItem
                      key={j.id}
                      j={j}
                      open={open === j.id}
                      onToggle={() => setOpen(open === j.id ? null : j.id)}
                    />
                  ))}
                </tbody>
              </DataTable>
              {shown.length > limit && (
                <div className="mt-4 text-center">
                  <button
                    type="button"
                    onClick={() => setLimit((l) => l + PAGE)}
                    className="text-[12.5px] font-medium text-brand hover:underline"
                  >
                    Show {Math.min(PAGE, shown.length - limit)} more
                  </button>
                </div>
              )}
            </>
          )}
        </Card>

        <Card title="Balances pency.ai tracks" icon={Wallet}>
          {balances.isLoading ? (
            <div className="space-y-2" role="status" aria-busy="true">
              <span className="sr-only">Loading balances…</span>
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-8 animate-pulse rounded-lg bg-bg-elevated" />
              ))}
            </div>
          ) : balances.error ? (
            <p className="text-[13px] text-fg-muted">
              The balances didn’t load. Refresh the page to try again.
            </p>
          ) : !balances.data?.length ? (
            <p className="text-[13px] leading-relaxed text-fg-muted">
              Wallets, advances and loans that pency.ai’s journals move show here with what’s left in
              them, e.g. an Uber wallet after the rides paid from it.
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {balances.data.map((b) => (
                <li
                  key={b.account}
                  className="flex items-center justify-between gap-3 py-2 text-[13px]"
                >
                  <span className="text-fg">{b.account}</span>
                  <span
                    className={cn(
                      "font-semibold tabular-nums",
                      b.balance < 0 ? "text-negative" : "text-fg",
                    )}
                  >
                    {b.balance < 0 && b.group !== "asset"
                      ? `${inr(-b.balance)} Dr`
                      : inr(b.balance)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <SourceNote source={source} />
    </Page>
  );
}

function PendingItem({ p }: { p: PendingJournal }) {
  return (
    <li className="py-3 text-[13px]">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium text-fg">{p.narration}</span>
        <span className="text-[12px] text-fg-subtle">
          {fmtDate(p.date)} · drafted {timeAgo(p.createdAt)}
        </span>
      </div>
      <ul className="mt-1.5 space-y-0.5 font-mono text-[12px] text-fg-muted">
        {p.lines.map((l, i) => (
          <li key={i} className="flex justify-between gap-4">
            <span>
              {l.debit > 0 ? "Dr" : "Cr"} {l.account}
              {l.newAccount && <span className="opacity-70"> (new account)</span>}
            </span>
            <span className="tabular-nums text-fg">
              {inr(l.debit || l.credit, { paise: true })}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-1.5 text-[12px] text-fg-subtle">
        Posts to {p.postsTo} once approved
        {p.answerableOnWhatsApp ? ", here or with a YES on WhatsApp." : " in Approvals."}
      </p>
    </li>
  );
}

function JournalItem({
  j,
  open,
  onToggle,
}: {
  j: JournalRow;
  open: boolean;
  onToggle: () => void;
}) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <Fragment>
      <tr className="cursor-pointer hover:bg-bg-subtle/50" onClick={onToggle}>
        <Td className="w-6">
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? "Hide the entry's lines" : "Show the entry's lines"}
            onClick={(e) => {
              e.stopPropagation();
              onToggle();
            }}
            className="grid h-6 w-6 place-items-center rounded-md text-fg-muted hover:bg-bg-subtle hover:text-fg"
          >
            <Chevron className="h-4 w-4" />
          </button>
        </Td>
        <Td className="whitespace-nowrap text-fg-muted">{fmtDate(j.date)}</Td>
        <Td>
          <span className="text-fg">{j.narration || "No narration"}</span>
          {j.byFinai && (
            <span className="ml-2 inline-flex items-center gap-1 rounded-full border border-brand/30 bg-brand/10 px-1.5 py-0.5 align-middle text-[10.5px] font-semibold text-brand">
              <Sparkles className="h-3 w-3" /> pency.ai
            </span>
          )}
          {j.status === "draft" && (
            <span className="ml-2 rounded-full border border-border px-1.5 py-0.5 align-middle text-[10.5px] text-fg-muted">
              Draft in Zoho
            </span>
          )}
        </Td>
        <Td mono className="text-fg-muted">
          {j.number ?? "—"}
          {j.reference && <span className="block text-[11px] text-fg-subtle">{j.reference}</span>}
        </Td>
        <Td right className="font-semibold">
          {inr(j.total, { paise: true })}
        </Td>
      </tr>
      {open && (
        <tr>
          <td colSpan={5} className="border-b border-border/70 bg-bg-subtle/40 px-3 py-3">
            <JournalLines id={j.id} />
          </td>
        </tr>
      )}
    </Fragment>
  );
}

function JournalLines({ id }: { id: string }) {
  const q = trpc.journals.lines.useQuery({ id }, { staleTime: 5 * 60_000, retry });
  if (q.isLoading) {
    return <p className="text-[12.5px] text-fg-muted">Loading the entry…</p>;
  }
  if (q.error || !q.data) {
    return <p className="text-[12.5px] text-fg-muted">The entry’s lines didn’t load.</p>;
  }
  const debit = q.data.reduce((s, l) => s + l.debit, 0);
  return (
    <table className="w-full text-[12.5px]" aria-label="Debits and credits">
      <thead>
        <tr className="text-left font-mono text-[10.5px] uppercase tracking-[0.1em] text-fg-subtle">
          <th className="pb-1.5 font-medium">Account</th>
          <th className="pb-1.5 text-right font-medium">Debit</th>
          <th className="pb-1.5 text-right font-medium">Credit</th>
        </tr>
      </thead>
      <tbody>
        {q.data.map((l, i) => (
          <tr key={i}>
            <td className="py-1 pr-3">
              <span className="text-fg">{l.account}</span>
              {l.description && (
                <span className="block text-[11.5px] text-fg-subtle">{l.description}</span>
              )}
            </td>
            <td className="py-1 text-right tabular-nums">
              {l.debit ? inr(l.debit, { paise: true }) : ""}
            </td>
            <td className="py-1 text-right tabular-nums">
              {l.credit ? inr(l.credit, { paise: true }) : ""}
            </td>
          </tr>
        ))}
        <tr className="border-t border-border font-semibold">
          <td className="pt-1.5">{plural(q.data.length, "line")}</td>
          <td className="pt-1.5 text-right tabular-nums">{inr(debit, { paise: true })}</td>
          <td className="pt-1.5 text-right tabular-nums">
            {inr(
              q.data.reduce((s, l) => s + l.credit, 0),
              { paise: true },
            )}
          </td>
        </tr>
      </tbody>
    </table>
  );
}
