"use client";

import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  FileSpreadsheet,
  Landmark,
  ListChecks,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { PnLLine } from "@/lib/bank/pnl";
import type { BankLineRow, BankPagePeriod } from "@/lib/bank/portal";
import { downloadCsv } from "@/lib/portal/csv";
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
  Segmented,
  StatTile,
  Td,
  Th,
  timeAgo,
  useSignedOutRedirect,
} from "./ui";

const retry = (count: number, err: { data?: { code?: string } | null }) =>
  err.data?.code !== "UNAUTHORIZED" && count < 2;

const PERIODS: { value: BankPagePeriod; label: string }[] = [
  { value: "this_month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "this_year", label: "This financial year" },
];

const LINE_STATUS: Record<string, { label: string; cls: string }> = {
  recorded: { label: "Recorded in Zoho", cls: "border-brand/30 bg-brand/10 text-brand" },
  recording: { label: "Recording…", cls: "border-info/30 bg-info/10 text-info" },
  suggested: { label: "Waiting for your OK", cls: "border-warning/30 bg-warning/10 text-warning" },
  failed: { label: "Zoho refused it", cls: "border-negative/30 bg-negative/10 text-negative" },
  left: { label: "To match in Zoho", cls: "border-border-strong bg-bg-subtle text-fg-muted" },
};

const SOURCE: Record<string, string> = {
  rule: "Your rule",
  ai: "pency.ai",
  guess: "pency.ai’s guess",
  user: "You",
};

const STATEMENT_STATUS: Record<string, string> = {
  ready: "Waiting for the account",
  importing: "Importing…",
  imported: "Imported to Zoho",
};

function pctChange(now: number, before: number | undefined): number | null {
  if (before === undefined || before === 0) return null;
  return ((now - before) / Math.abs(before)) * 100;
}

export function BankView() {
  const [period, setPeriod] = useState<BankPagePeriod>("this_month");
  const [accountId, setAccountId] = useState<string | null>(null);
  const utils = trpc.useUtils();
  const q = trpc.bank.overview.useQuery(
    { period, accountId },
    { staleTime: 60_000, retry, placeholderData: (prev) => prev },
  );
  useSignedOutRedirect(q.error?.data?.code);

  const sync = trpc.bank.sync.useMutation({
    onSettled: () => utils.bank.overview.invalidate(),
  });
  // Bring the copy up to date from Zoho once per period when it's old.
  const synced = useRef(new Set<string>());
  const needsSync = q.data?.needsSync;
  useEffect(() => {
    if (!needsSync || sync.isPending || synced.current.has(period)) return;
    synced.current.add(period);
    sync.mutate({ period });
  }, [needsSync, period, sync]);

  if (q.error) return <LoadError what="bank data" />;
  if (!q.data) return <PageSkeleton label="bank" />;

  const d = q.data;
  const { pnl } = d;
  const noData = d.accounts.length === 0 && d.statements.length === 0 && d.lines.length === 0;
  const accountName = d.accounts.find((a) => a.accountId === d.accountId)?.name;

  const exportCsv = () =>
    downloadCsv(
      `finai-bank-lines-${d.period.key}.csv`,
      ["Date", "Who", "In/Out", "Amount", "Filed as", "Account", "Sorted by", "Status"],
      d.lines.map((l) => [
        l.date,
        l.counterparty,
        l.direction,
        l.amount,
        l.kind,
        l.category ?? "",
        SOURCE[l.source] ?? l.source,
        LINE_STATUS[l.status]?.label ?? l.status,
      ]),
    );

  return (
    <Page>
      <PageHeader
        eyebrow="Books"
        title="Bank"
        description="Your bank and card accounts from Zoho Books, the profit and loss from what went through them, and the statements pency.ai sorted for you on WhatsApp."
        actions={
          <>
            <SyncNote
              connected={d.connected}
              syncing={sync.isPending}
              failed={sync.isError}
              lastSyncedAt={d.lastSyncedAt}
            />
            <ExportButton onClick={exportCsv} disabled={d.lines.length === 0} />
          </>
        }
      />

      {noData ? (
        <Card>
          <EmptyState
            icon={Landmark}
            title={sync.isPending ? "Reading your bank accounts from Zoho…" : "No bank data yet"}
            body={
              d.connected
                ? "Send pency.ai a bank or card statement on WhatsApp (PDF or Excel). It reads every line, suggests where each one goes, and records them in Zoho Books when you say OK. Accounts with a bank feed in Zoho show here too."
                : "Connect Zoho Books to see your bank accounts, then send pency.ai a statement on WhatsApp to sort its lines."
            }
            action={
              !d.connected && (
                <PrimaryLink href="/settings?tab=integrations">Connect Zoho Books</PrimaryLink>
              )
            }
          />
        </Card>
      ) : (
        <>
          {d.accounts.length > 0 && (
            <section
              className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
              aria-label="Bank and card accounts"
            >
              {d.accounts.map((a) => {
                const on = d.accountId === a.accountId;
                const warning = a.consentExpired
                  ? "The bank feed’s consent has run out. Renew it in Zoho."
                  : a.needsOtp
                    ? "The bank asks for an OTP: refresh the feed in Zoho."
                    : a.consentDaysLeft != null && a.consentDaysLeft <= 7
                      ? `The feed’s consent runs out in ${plural(a.consentDaysLeft, "day")}.`
                      : null;
                return (
                  <button
                    key={a.accountId}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setAccountId(on ? null : a.accountId)}
                    className={cn(
                      "rounded-2xl border bg-surface p-4 text-left transition-colors hover:border-border-strong",
                      on ? "border-brand/60" : "border-border",
                    )}
                  >
                    <p className="flex items-center gap-1.5 truncate text-[12.5px] text-fg-muted">
                      <Landmark className="h-3.5 w-3.5 shrink-0" />
                      {a.name}
                    </p>
                    <p className="mt-1.5 text-[22px] font-bold tabular-nums tracking-tight text-fg">
                      {inr(a.balance)}
                    </p>
                    <p className="mt-1 text-[12px] text-fg-muted">
                      {a.bankBalance != null
                        ? `Bank says ${inr(a.bankBalance)}`
                        : "Balance in Zoho Books"}
                      {a.uncategorized ? ` · ${plural(a.uncategorized, "line")} to categorise` : ""}
                    </p>
                    {warning && (
                      <p className="mt-1.5 flex items-start gap-1 text-[11.5px] text-warning">
                        <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
                        {warning}
                      </p>
                    )}
                  </button>
                );
              })}
            </section>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <Segmented label="Period" value={period} onChange={setPeriod} options={PERIODS} />
            <p className="text-[12.5px] text-fg-muted">
              {d.period.label}
              {accountName ? ` · ${accountName}` : " · all accounts"}
              {accountName && (
                <button
                  type="button"
                  onClick={() => setAccountId(null)}
                  className="ml-2 font-medium text-brand hover:underline"
                >
                  Show all
                </button>
              )}
            </p>
          </div>

          <section
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
            aria-label="Profit and loss from the bank"
          >
            <StatTile
              label="Money in"
              icon={ArrowDownLeft}
              value={inr(pnl.moneyIn)}
              sub={changeText(pnl.moneyIn, d.previous?.moneyIn, d.period.previousLabel)}
            />
            <StatTile
              label="Money out"
              icon={ArrowUpRight}
              value={inr(pnl.moneyOut)}
              sub={changeText(pnl.moneyOut, d.previous?.moneyOut, d.period.previousLabel)}
            />
            <StatTile
              label={pnl.net >= 0 ? "Profit" : "Loss"}
              value={inr(Math.abs(pnl.net))}
              tone={pnl.net >= 0 ? "brand" : "bad"}
              sub={plural(pnl.count, "transaction")}
            />
            <StatTile
              label="Not categorised in Zoho"
              value={pnl.unsorted.count}
              tone={pnl.unsorted.count ? "warn" : "default"}
              sub={
                pnl.unsorted.count
                  ? `${inr(pnl.unsorted.moneyIn)} in · ${inr(pnl.unsorted.moneyOut)} out`
                  : "Everything is sorted"
              }
            />
          </section>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <Card title="Money in, by who paid" icon={ArrowDownLeft}>
              <Breakdown lines={pnl.inBySource} total={pnl.moneyIn} empty="No money came in." />
            </Card>
            <Card title="Money out, by category" icon={ArrowUpRight}>
              <Breakdown
                lines={pnl.outByCategory}
                total={pnl.moneyOut}
                empty="No money went out."
              />
            </Card>
          </div>

          {(pnl.toMatch.count > 0 || pnl.notCounted.count > 0) && (
            <Card title="Left out of the profit, or still to match">
              <ul className="space-y-1.5 text-[13px] text-fg-muted">
                {pnl.toMatch.count > 0 && (
                  <li>
                    {plural(
                      pnl.toMatch.count,
                      "client payment or bill",
                      "client payments and bills",
                    )}{" "}
                    ({inr(pnl.toMatch.moneyIn)} in, {inr(pnl.toMatch.moneyOut)} out) are counted,
                    but still need matching with their invoices and bills in Zoho.
                  </li>
                )}
                {pnl.notCounted.count > 0 && (
                  <li>
                    {plural(pnl.notCounted.count, "transfer")} between your own accounts or by the
                    owner ({inr(pnl.notCounted.amount)}) aren’t profit or loss, so they’re left out.
                  </li>
                )}
              </ul>
            </Card>
          )}

          <Card
            title="Statement lines pency.ai sorted"
            icon={ListChecks}
            action={<LineCounts counts={d.lineCounts} />}
          >
            {d.lines.length === 0 ? (
              <p className="text-[13px] text-fg-muted">
                Send pency.ai a bank statement on WhatsApp and it suggests where each line goes. Its
                suggestions, and what it recorded in Zoho, show here.
              </p>
            ) : (
              <LinesTable lines={d.lines} />
            )}
          </Card>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            <Card
              title="Statements sent on WhatsApp"
              icon={FileSpreadsheet}
              className="lg:col-span-2"
            >
              {d.statements.length === 0 ? (
                <p className="text-[13px] text-fg-muted">
                  No statements yet. Send a PDF or Excel statement to pency.ai on WhatsApp.
                </p>
              ) : (
                <DataTable label="Statements">
                  <thead>
                    <tr>
                      <Th>File</Th>
                      <Th>Dates</Th>
                      <Th>Account</Th>
                      <Th right>Lines</Th>
                      <Th>Status</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.statements.map((s) => (
                      <tr key={s.id}>
                        <Td>
                          <span className="block max-w-[220px] truncate text-fg" title={s.fileName}>
                            {s.fileName}
                          </span>
                          <span className="block text-[11.5px] text-fg-subtle">
                            Sent {timeAgo(s.sentAt)}
                          </span>
                        </Td>
                        <Td className="whitespace-nowrap text-fg-muted">
                          {fmtDate(s.dateFrom)} – {fmtDate(s.dateTo)}
                        </Td>
                        <Td className="text-fg-muted">
                          {s.account ?? (s.accountLast4 ? `Account ending ${s.accountLast4}` : "—")}
                        </Td>
                        <Td right>
                          {s.lines}
                          {s.imported != null && (
                            <span className="block text-[11.5px] text-fg-subtle">
                              {s.imported} new
                              {s.skipped ? ` · ${s.skipped} already there` : ""}
                            </span>
                          )}
                        </Td>
                        <Td className="text-fg-muted">
                          {STATEMENT_STATUS[s.status] ?? s.status}
                          {s.balanceCheck === "ok" && (
                            <span className="block text-[11.5px] text-fg-subtle">
                              Balances add up
                            </span>
                          )}
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </DataTable>
              )}
            </Card>

            <Card title="What pency.ai has learned" icon={Sparkles}>
              {d.rules.length === 0 ? (
                <p className="text-[13px] leading-relaxed text-fg-muted">
                  When you tell pency.ai where a payment goes (“Swiggy is meals”), it remembers, and
                  sorts the next statement the same way.
                </p>
              ) : (
                <ul className="divide-y divide-border">
                  {d.rules.map((r) => (
                    <li
                      key={`${r.counterparty}-${r.direction}`}
                      className="flex items-start justify-between gap-3 py-2 text-[13px]"
                    >
                      <span className="text-fg">
                        {r.counterparty}
                        <span className="block text-[11.5px] text-fg-subtle">
                          {r.direction === "in" ? "Money in" : "Money out"}
                        </span>
                      </span>
                      <span className="text-right text-fg-muted">{r.category ?? r.kind}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </>
      )}

      <p className="text-[12px] text-fg-subtle">
        From Zoho Books’ bank transactions, copied by pency.ai
        {d.lastSyncedAt ? ` ${timeAgo(d.lastSyncedAt)}` : ""}.
      </p>
    </Page>
  );
}

function changeText(now: number, before: number | undefined, label: string | null) {
  const pct = pctChange(now, before);
  if (pct === null || !label)
    return label ? `Nothing in ${label.split(" (")[0].toLowerCase()}` : "";
  const sign = pct >= 0 ? "▲" : "▼";
  return `${sign} ${Math.abs(pct).toFixed(Math.abs(pct) < 10 ? 1 : 0)}% vs ${label.split(" (")[0].toLowerCase()}`;
}

function SyncNote({
  connected,
  syncing,
  failed,
  lastSyncedAt,
}: {
  connected: boolean;
  syncing: boolean;
  failed: boolean;
  lastSyncedAt: string | null;
}) {
  if (!connected) return null;
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-fg-muted">
      <RefreshCw className={cn("h-3.5 w-3.5", syncing && "animate-spin")} />
      {syncing
        ? "Updating from Zoho…"
        : failed
          ? "Couldn’t reach Zoho; showing the last copy"
          : lastSyncedAt
            ? `Updated ${timeAgo(lastSyncedAt)}`
            : "Not read from Zoho yet"}
    </span>
  );
}

function Breakdown({ lines, total, empty }: { lines: PnLLine[]; total: number; empty: string }) {
  if (lines.length === 0) return <p className="text-[13px] text-fg-muted">{empty}</p>;
  const top = lines.slice(0, 8);
  const rest = lines.slice(8);
  const rows = rest.length
    ? [
        ...top,
        {
          name: `${rest.length} more`,
          amount: rest.reduce((s, l) => s + l.amount, 0),
          count: rest.reduce((s, l) => s + l.count, 0),
        },
      ]
    : top;
  return (
    <ul className="space-y-2.5">
      {rows.map((l) => {
        const share = total > 0 ? (l.amount / total) * 100 : 0;
        return (
          <li key={l.name} className="text-[13px]">
            <div className="flex items-baseline justify-between gap-3">
              <span className="truncate text-fg">{l.name}</span>
              <span className="shrink-0 tabular-nums text-fg">
                {inr(l.amount)}
                <span className="ml-1.5 text-[11.5px] text-fg-subtle">{share.toFixed(0)}%</span>
              </span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-bg-subtle">
              <div className="h-full rounded-full bg-brand/70" style={{ width: `${share}%` }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function LineCounts({ counts }: { counts: Record<string, number> }) {
  const parts = (["recorded", "suggested", "left", "failed"] as const)
    .filter((k) => counts[k])
    .map((k) => `${counts[k]} ${LINE_STATUS[k].label.toLowerCase()}`);
  if (!parts.length) return null;
  return <span className="text-fg-muted">{parts.join(" · ")}</span>;
}

function LinesTable({ lines }: { lines: BankLineRow[] }) {
  const [limit, setLimit] = useState(40);
  return (
    <>
      <DataTable label="Statement lines">
        <thead>
          <tr>
            <Th>Date</Th>
            <Th>Who</Th>
            <Th right>Amount</Th>
            <Th>Filed as</Th>
            <Th>Sorted by</Th>
            <Th>Status</Th>
          </tr>
        </thead>
        <tbody>
          {lines.slice(0, limit).map((l) => {
            const s = LINE_STATUS[l.status] ?? {
              label: l.status,
              cls: "border-border text-fg-muted",
            };
            return (
              <tr key={l.id}>
                <Td className="whitespace-nowrap text-fg-muted">{fmtDate(l.date)}</Td>
                <Td className="text-fg">{l.counterparty}</Td>
                <Td
                  right
                  className={cn("font-semibold", l.direction === "in" ? "text-brand" : "text-fg")}
                >
                  {l.direction === "in" ? "+" : "−"}
                  {inr(l.amount, { paise: true })}
                </Td>
                <Td>
                  <span className="text-fg">{l.category ?? l.kind}</span>
                  {l.category && (
                    <span className="block text-[11.5px] text-fg-subtle">{l.kind}</span>
                  )}
                </Td>
                <Td className="text-fg-muted">{SOURCE[l.source] ?? l.source}</Td>
                <Td>
                  <span
                    className={cn(
                      "inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-[11.5px] font-semibold",
                      s.cls,
                    )}
                    title={l.error ?? undefined}
                  >
                    {s.label}
                  </span>
                  {l.status === "failed" && l.error && (
                    <span className="mt-0.5 block max-w-[220px] truncate text-[11px] text-fg-subtle">
                      {l.error}
                    </span>
                  )}
                </Td>
              </tr>
            );
          })}
        </tbody>
      </DataTable>
      {lines.length > limit && (
        <div className="mt-4 text-center">
          <button
            type="button"
            onClick={() => setLimit((n) => n + 40)}
            className="text-[12.5px] font-medium text-brand hover:underline"
          >
            Show {Math.min(40, lines.length - limit)} more
          </button>
        </div>
      )}
    </>
  );
}
