"use client";

import {
  ArrowRight,
  BadgePercent,
  BarChart3,
  Building2,
  Check,
  ClipboardCheck,
  FileText,
  HandCoins,
  Landmark,
  type LucideIcon,
  MessageCircle,
  MessagesSquare,
  Mic,
  Receipt,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Users,
  Wallet,
} from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { ActivityItem, useActivity } from "@/components/portal/activity-view";
import { AgingBars } from "@/components/portal/aging";
import { clientHref } from "@/components/portal/clients-view";
import { invoiceHref } from "@/components/portal/invoice-view";
import { ChartLegend, SalesChart } from "@/components/portal/sales-chart";
import {
  Card,
  Delta,
  EmptyState,
  fmtDate,
  inr,
  LoadError,
  plural,
  SourceNote,
  StatTile,
  StatusPill,
  TextLink,
  timeAgo,
  useBooks,
  useSignedOutRedirect,
} from "@/components/portal/ui";
import {
  agedReceivables,
  fyLabel,
  mergeClients,
  monthlySeries,
  pctChange,
  periodAvailable,
  periodRange,
  profitAndLoss,
} from "@/lib/portal/statements";
import { trpc } from "@/lib/trpc/client";
import { cn } from "@/lib/utils";

/** pency.ai's WhatsApp number, digits only with country code (e.g. 919876543210). */
const WHATSAPP_NUMBER = (process.env.NEXT_PUBLIC_WHATSAPP_NUMBER ?? "").replace(/\D/g, "");
const whatsappLink = (text: string) =>
  `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(text)}`;

/** Where customers write about their account, if set (e.g. support@…). */
const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? "";

const PLAN_LABEL = { basic: "Basic", pro: "Pro", exclusive: "Exclusive" } as const;

const TOOLS: { icon: LucideIcon; title: string; body: string; try: string; where: string }[] = [
  {
    icon: Receipt,
    title: "Record bills and receipts",
    body: "Send a photo or PDF of any bill. pency.ai reads the vendor, GSTIN, invoice number and tax, and records it.",
    try: "📷 A photo of today's fuel bill",
    where: "WhatsApp",
  },
  {
    icon: FileText,
    title: "Raise invoices by chat",
    body: "Say who to bill and for what. pency.ai drafts the invoice in Zoho Books and sends it only after you approve.",
    try: "Invoice Sharma Textiles ₹45,000 for the March retainer",
    where: "WhatsApp",
  },
  {
    icon: ShieldCheck,
    title: "Approve before anything goes out",
    body: "Every invoice waits for your yes. Approve, edit or reject it on WhatsApp or in Approvals.",
    try: "Reply YES to send, or NO to stop",
    where: "WhatsApp · Approvals",
  },
  {
    icon: Mic,
    title: "Speak instead of typing",
    body: "Send a voice note in English or Hindi. pency.ai turns it into an entry or an answer.",
    try: "🎙 “Paid ₹1,200 for printer ink today”",
    where: "WhatsApp",
  },
  {
    icon: Wallet,
    title: "Ask about your money",
    body: "Who owes you, recent invoices, and profit and loss from the bank transactions in Zoho Books.",
    try: "Who hasn't paid me this month?",
    where: "WhatsApp",
  },
  {
    icon: BadgePercent,
    title: "GST-ready records",
    body: "GSTIN, invoice numbers and the CGST, SGST and IGST split are captured on every bill, ready for filing.",
    try: "What's my GST input this month?",
    where: "WhatsApp",
  },
];

function greeting() {
  const h = Number(
    new Intl.DateTimeFormat("en-IN", {
      hour: "numeric",
      hour12: false,
      timeZone: "Asia/Kolkata",
    }).format(new Date()),
  );
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export function CustomerHome() {
  const { data, isLoading, error } = trpc.home.overview.useQuery(undefined, {
    refetchOnWindowFocus: true,
    retry: (count, err) => err.data?.code !== "UNAUTHORIZED" && count < 2,
  });
  useSignedOutRedirect(error?.data?.code);
  const books = useBooks();
  const activity = useActivity(6);

  if (error?.data?.code === "UNAUTHORIZED") return <HomeSkeleton />;
  if (error) {
    return (
      <div className="mx-auto max-w-5xl rounded-2xl border border-border bg-surface p-6 text-sm text-fg-muted">
        Your dashboard didn’t load. Refresh the page to try again.
      </div>
    );
  }
  if (isLoading || !data) return <HomeSkeleton />;

  const first = data.me.name.trim().split(/\s+/)[0] || "there";
  const steps: Step[] = [
    {
      title: "Account approved",
      body: "Welcome to pency.ai. Your company is set up.",
      done: true,
    },
    {
      title: "Connect Zoho Books",
      body: data.zoho.connected
        ? `Connected to ${data.zoho.orgName ?? "Zoho Books"}.`
        : "pency.ai records bills and drafts invoices in your Zoho Books.",
      done: data.zoho.connected,
      action: { label: "Connect", href: "/settings?tab=integrations" },
    },
    {
      title: "Say hello on WhatsApp",
      body: data.whatsappUsed
        ? "You're chatting with pency.ai."
        : WHATSAPP_NUMBER
          ? "Save pency.ai's number and send your first message."
          : "Your pency.ai WhatsApp number will appear here once it's live.",
      done: data.whatsappUsed,
      action: WHATSAPP_NUMBER
        ? { label: "Open WhatsApp", href: whatsappLink("Hi pency.ai"), external: true }
        : undefined,
    },
    {
      title: "Send your first bill or invoice",
      body:
        data.approvals.total > 0
          ? "Your first entry is in. Nice."
          : "Send a bill photo or ask for an invoice. It shows up here for your OK.",
      done: data.approvals.total > 0,
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  const pending = data.approvals.pending;
  // Companies that signed themselves up see "Next steps" until they hide them.
  const welcome = !!data.selfSignup && !data.selfSignup.nextStepsHidden;

  return (
    <div className="relative mx-auto max-w-7xl space-y-5 pb-12">
      {/* A soft green glow behind the greeting, as on the landing page. */}
      <div
        aria-hidden
        className="pointer-events-none absolute -top-24 left-1/2 h-72 w-[min(900px,100%)] -translate-x-1/2 bg-[radial-gradient(ellipse_at_center,rgba(37,211,102,0.13),transparent_65%)]"
      />
      {data.selfSignup && !data.selfSignup.emailVerified && (
        <ConfirmEmailBanner email={data.me.email} />
      )}

      {/* Welcome */}
      <header className="relative flex flex-wrap items-end justify-between gap-4 pt-2">
        <div>
          <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-brand">
            {greeting()}
          </p>
          <h1 className="mt-1.5 text-[30px] font-extrabold leading-tight tracking-tight text-fg">
            {welcome ? `Welcome, ${first}` : first}
          </h1>
          <p className="mt-1 text-[13.5px] text-fg-muted">
            {welcome ? (
              data.zoho.connected ? (
                "Your business, WhatsApp number and Zoho Books are set up."
              ) : (
                "Your business and WhatsApp number are set up. One more connection and you can invoice."
              )
            ) : (
              <>
                {data.company.name}
                {data.company.place && ` · ${data.company.place}`}
              </>
            )}
          </p>
        </div>
        <div className="flex flex-col items-end gap-2">
          {data.plan && (
            <span className="rounded-full border border-brand/40 bg-brand/10 px-3 py-1 text-[12px] font-semibold text-brand">
              {PLAN_LABEL[data.plan]} plan
            </span>
          )}
          {books.data && (
            <SourceNote source={books.data._source} generatedAt={books.data.generatedAt} />
          )}
        </div>
      </header>

      {pending > 0 && (
        <Link
          href="/approvals"
          className="relative flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-brand/50 bg-brand/5 px-5 py-3.5 shadow-[0_0_30px_-16px_rgba(37,211,102,0.7)] transition-colors hover:bg-brand/10"
        >
          <span className="flex items-center gap-3">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-brand-gradient text-white">
              <ClipboardCheck className="h-4.5 w-4.5" />
            </span>
            <span>
              <span className="block text-[14px] font-semibold text-fg">
                {pending} {pending === 1 ? "invoice is" : "invoices are"} waiting for your OK
              </span>
              <span className="block text-[12.5px] text-fg-muted">
                Nothing is emailed to your client until you approve it.
              </span>
            </span>
          </span>
          <span className="inline-flex items-center gap-1 text-[13px] font-semibold text-brand">
            Review now <ArrowRight className="h-4 w-4" />
          </span>
        </Link>
      )}

      <BooksSummary books={books} pending={pending} reviewed={data.approvals.reviewedThisMonth} />

      {welcome && <NextSteps zohoConnected={data.zoho.connected} />}

      {/* Setup, until it's done */}
      {!data.selfSignup && doneCount < steps.length && (
        <section className="relative rounded-2xl border border-border bg-surface p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[15px] font-semibold text-fg">Get set up</h2>
            <span className="text-[12px] text-fg-muted">
              {doneCount} of {steps.length} done
            </span>
          </div>
          <div
            className="mt-3 h-1.5 overflow-hidden rounded-full bg-bg-subtle"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={steps.length}
            aria-valuenow={doneCount}
            aria-label="Setup progress"
          >
            <div
              className="h-full rounded-full bg-[linear-gradient(90deg,#00a884,#25d366)] shadow-[0_0_12px_rgba(37,211,102,0.5)] transition-[width] duration-500"
              style={{ width: `${(doneCount / steps.length) * 100}%` }}
            />
          </div>
          <ol className="mt-4 grid gap-x-8 divide-y divide-border md:grid-cols-2 md:divide-y-0">
            {steps.map((s, i) => (
              <SetupStep key={s.title} step={s} n={i + 1} />
            ))}
          </ol>
        </section>
      )}

      <BooksDetail books={books} activity={activity} />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {/* Tools */}
        <section aria-labelledby="tools-h" className="lg:col-span-2">
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h2 id="tools-h" className="text-[15px] font-semibold text-fg">
              What you can do with pency.ai
            </h2>
            <span className="text-[12px] text-fg-muted">Mostly on WhatsApp</span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {TOOLS.map((t) => (
              <ToolCard key={t.title} tool={t} />
            ))}
          </div>
        </section>

        {/* Account */}
        <aside className="space-y-5 lg:pt-8">
          <section className="rounded-2xl border border-border bg-surface p-5">
            <h2 className="flex items-center gap-2 text-[15px] font-semibold text-fg">
              <Building2 className="h-4 w-4 text-fg-muted" /> Your account
            </h2>
            <dl className="mt-3 space-y-2.5 text-[13px]">
              <Row k="Company" v={data.company.name} />
              <Row k="GSTIN" v={data.company.gstin} mono />
              <Row
                k="Plan"
                v={data.plan ? `${PLAN_LABEL[data.plan]} · details coming soon` : null}
              />
              <Row
                k="Member since"
                v={
                  data.approvedAt
                    ? new Date(data.approvedAt).toLocaleDateString("en-IN", {
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                        timeZone: "Asia/Kolkata",
                      })
                    : null
                }
              />
              <Row
                k="Zoho Books"
                v={data.zoho.connected ? (data.zoho.orgName ?? "Connected") : "Not connected"}
              />
              <Row k="Signed in as" v={data.me.email} />
              <Row
                k="Your role"
                v={data.me.role ? data.me.role[0].toUpperCase() + data.me.role.slice(1) : null}
              />
            </dl>
          </section>

          <section className="rounded-2xl border border-border bg-surface p-5">
            <h2 className="flex items-center gap-2 text-[15px] font-semibold text-fg">
              <MessagesSquare className="h-4 w-4 text-fg-muted" /> Need help?
            </h2>
            <p className="mt-2 text-[13px] leading-relaxed text-fg-muted">
              Ask pency.ai on WhatsApp: it can explain anything it does.
              {SUPPORT_EMAIL ? (
                <>
                  {" "}
                  For your account, write to{" "}
                  <a
                    href={`mailto:${SUPPORT_EMAIL}`}
                    className="font-medium text-brand hover:underline"
                  >
                    {SUPPORT_EMAIL}
                  </a>
                  .
                </>
              ) : (
                " For anything about your account, contact the pency.ai team."
              )}
            </p>
            {WHATSAPP_NUMBER && (
              <a
                href={whatsappLink("Hi pency.ai, I need help")}
                target="_blank"
                rel="noreferrer"
                className="mt-3 inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 text-[13px] font-medium text-fg hover:bg-bg-subtle"
              >
                <MessageCircle className="h-4 w-4 text-brand" /> Message pency.ai
              </a>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}

type Books = ReturnType<typeof useBooks>;

/** This month's headline numbers. */
function BooksSummary({
  books,
  pending,
  reviewed,
}: {
  books: Books;
  pending: number;
  reviewed: number;
}) {
  const now = useMemo(() => new Date(), []);
  const figures = useMemo(() => {
    if (!books.data) return null;
    const inv = books.data.invoices.all;
    const exp = books.data.expensesData.all;
    const month = profitAndLoss(inv, exp, periodRange("this_month", now));
    const last = periodRange("last_month", now);
    const prev = periodAvailable("last_month", now) ? profitAndLoss(inv, exp, last) : null;
    const owed = agedReceivables(inv).totals;
    return { month, prev, owed };
  }, [books.data, now]);

  const approvals = (
    <StatTile
      label="Waiting for your review"
      value={pending}
      sub={pending ? "Open Approvals" : `${reviewed} reviewed this month`}
      icon={ClipboardCheck}
      tone={pending ? "brand" : "default"}
      href="/approvals"
    />
  );

  if (!figures) {
    return (
      <section
        className="relative grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5"
        aria-label="This month"
      >
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-[104px] animate-pulse rounded-2xl bg-bg-elevated" />
        ))}
        {approvals}
      </section>
    );
  }
  const { month, prev, owed } = figures;
  const overdue = owed.total - owed.current;
  return (
    <section
      className="relative grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5"
      aria-label="This month"
    >
      <StatTile
        label="Sales this month"
        value={inr(month.sales)}
        sub={<Delta pct={prev ? pctChange(month.sales, prev.sales) : null} />}
        icon={TrendingUp}
        href="/reports"
      />
      <StatTile
        label="Expenses this month"
        value={inr(month.totalExpenses)}
        sub={
          <Delta
            pct={prev ? pctChange(month.totalExpenses, prev.totalExpenses) : null}
            goodWhenUp={false}
          />
        }
        icon={Receipt}
        href="/expenses"
      />
      <StatTile
        label={month.netProfit >= 0 ? "Profit this month" : "Loss this month"}
        value={inr(month.netProfit)}
        sub={
          month.marginPct === null
            ? "Before GST"
            : `${month.marginPct.toFixed(1)}% of sales · before GST`
        }
        icon={Wallet}
        tone={month.netProfit < 0 ? "bad" : "default"}
        href="/reports"
      />
      <StatTile
        label="Money owed to you"
        value={inr(owed.total)}
        sub={
          overdue > 0 ? (
            <span className="text-negative">{inr(overdue)} overdue</span>
          ) : (
            "Nothing overdue"
          )
        }
        icon={HandCoins}
        href="/clients"
      />
      {approvals}
    </section>
  );
}

/** Charts and lists from the books, plus pency.ai's latest activity. */
function BooksDetail({
  books,
  activity,
}: {
  books: Books;
  activity: ReturnType<typeof useActivity>;
}) {
  const now = useMemo(() => new Date(), []);
  const d = useMemo(() => {
    if (!books.data) return null;
    const inv = books.data.invoices.all;
    const exp = books.data.expensesData.all;
    const series = monthlySeries(inv, exp, now);
    const aging = agedReceivables(inv);
    const clients = mergeClients([], inv)
      .filter((c) => c.totals.invoiced > 0)
      .sort((a, b) => b.totals.invoiced - a.totals.invoiced)
      .slice(0, 5);
    const recentInvoices = [...inv]
      .sort((a, b) => b.issueDate.localeCompare(a.issueDate))
      .slice(0, 5);
    const recentBills = [...exp].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
    return { series, aging, clients, recentInvoices, recentBills };
  }, [books.data, now]);

  if (books.error) return <LoadError what="books" />;
  if (!d || !books.data) {
    return (
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="h-72 animate-pulse rounded-2xl bg-bg-elevated lg:col-span-2" />
        <div className="h-72 animate-pulse rounded-2xl bg-bg-elevated" />
      </div>
    );
  }
  const hasSeries = d.series.some((m) => m.sales > 0 || m.expenses > 0);
  const { accounts, totalBalance } = books.data.cash;
  const isZoho = books.data._source === "zoho";

  return (
    <>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Card
          title={`Sales and expenses, ${fyLabel(now)}`}
          icon={BarChart3}
          action={hasSeries ? <ChartLegend /> : undefined}
          className="lg:col-span-2"
        >
          {hasSeries ? (
            <SalesChart data={d.series} />
          ) : (
            <EmptyState
              icon={BarChart3}
              title="Your chart fills in as you go"
              body="Each month’s sales and expenses show here once invoices and bills come in through pency.ai or Zoho Books."
            />
          )}
        </Card>
        <Card
          title="Money owed to you"
          icon={HandCoins}
          action={<TextLink href="/reports">Full report</TextLink>}
        >
          <p className="mb-4 text-[24px] font-bold tabular-nums text-fg">
            {inr(d.aging.totals.total)}
          </p>
          <AgingBars totals={d.aging.totals} compact />
          {d.aging.rows.length > 0 && (
            <div className="mt-4 border-t border-border pt-3">
              <p className="mb-1.5 text-[12px] text-fg-subtle">Biggest balances</p>
              <ul className="space-y-1.5">
                {d.aging.rows.slice(0, 3).map((r) => (
                  <li key={r.id} className="flex justify-between gap-3 text-[13px]">
                    <Link href={clientHref(r.id)} className="truncate text-fg hover:text-brand">
                      {r.name}
                    </Link>
                    <span
                      className={cn("tabular-nums", r.oldestDays > 0 ? "text-negative" : "text-fg")}
                    >
                      {inr(r.total)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Card
          title="Recent invoices"
          icon={FileText}
          action={<TextLink href="/invoices">All invoices</TextLink>}
        >
          {d.recentInvoices.length === 0 ? (
            <p className="py-6 text-center text-[13px] text-fg-muted">No invoices yet this year.</p>
          ) : (
            <ul className="divide-y divide-border/70">
              {d.recentInvoices.map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-3 py-2.5">
                  <Link href={invoiceHref(i.id)} className="group min-w-0">
                    <span className="block truncate text-[13.5px] text-fg group-hover:text-brand">
                      {i.customerName}
                    </span>
                    <span className="block font-mono text-[11.5px] text-fg-subtle">
                      {i.number} · {fmtDate(i.issueDate)}
                    </span>
                  </Link>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <span className="text-[13px] font-semibold tabular-nums text-fg">
                      {inr(i.total)}
                    </span>
                    <StatusPill inv={i} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card
          title="Recent bills"
          icon={Receipt}
          action={<TextLink href="/expenses">All bills</TextLink>}
        >
          {d.recentBills.length === 0 ? (
            <p className="py-6 text-center text-[13px] text-fg-muted">
              No bills yet. Send pency.ai a photo of one on WhatsApp.
            </p>
          ) : (
            <ul className="divide-y divide-border/70">
              {d.recentBills.map((e) => (
                <li key={e.id} className="flex items-center justify-between gap-3 py-2.5">
                  <span className="min-w-0">
                    <span className="block truncate text-[13.5px] text-fg">
                      {e.vendorName || "Unknown vendor"}
                    </span>
                    <span className="block truncate text-[11.5px] text-fg-subtle">
                      {e.category || "Uncategorised"} · {fmtDate(e.date)}
                    </span>
                  </span>
                  <span className="shrink-0 text-[13px] font-semibold tabular-nums text-fg">
                    {inr(e.totalAmount)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card
          title="pency.ai activity"
          icon={Sparkles}
          action={<TextLink href="/activity">See all</TextLink>}
        >
          {activity.isLoading ? (
            <div className="h-40 animate-pulse rounded-xl bg-bg-elevated" />
          ) : activity.lines.length === 0 ? (
            <p className="py-6 text-center text-[13px] text-fg-muted">
              What pency.ai does for you on WhatsApp shows up here.
            </p>
          ) : (
            <ul className="divide-y divide-border/70">
              {activity.lines.slice(0, 5).map((l) => (
                <ActivityItem
                  key={l.id}
                  line={{ ...l, detail: l.detail ?? timeAgo(l.at) }}
                  showTime={false}
                />
              ))}
            </ul>
          )}
        </Card>
      </div>

      {(d.clients.length > 0 || accounts.length > 0) && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          {d.clients.length > 0 && (
            <Card
              title={`Top clients, ${fyLabel(now)}`}
              icon={Users}
              action={<TextLink href="/clients">All clients</TextLink>}
              className={accounts.length > 0 ? "lg:col-span-2" : "lg:col-span-3"}
            >
              <ul className="divide-y divide-border/70">
                {d.clients.map((c) => (
                  <li
                    key={c.id}
                    className="flex items-center justify-between gap-3 py-2.5 text-[13px]"
                  >
                    <Link
                      href={clientHref(c.id)}
                      className="min-w-0 truncate font-medium text-fg hover:text-brand"
                    >
                      {c.name}
                    </Link>
                    <span className="flex shrink-0 items-center gap-4 tabular-nums">
                      <span className="text-fg-subtle">
                        {plural(c.totals.invoiceCount, "invoice")}
                      </span>
                      <span className="w-28 text-right font-semibold text-fg">
                        {inr(c.totals.invoiced)}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {accounts.length > 0 && (
            <Card
              title="Cash in bank"
              icon={Landmark}
              className={d.clients.length > 0 ? "" : "lg:col-span-3"}
            >
              <p className="mb-3 text-[24px] font-bold tabular-nums text-fg">{inr(totalBalance)}</p>
              <ul className="space-y-2">
                {accounts.map((a) => (
                  <li key={a.id} className="flex justify-between gap-3 text-[13px]">
                    <span className="min-w-0 truncate text-fg-muted">
                      {a.name}
                      {a.accountNumberMasked && (
                        <span className="ml-1 font-mono text-[11.5px]">
                          {a.accountNumberMasked}
                        </span>
                      )}
                    </span>
                    <span className="tabular-nums text-fg">{inr(a.balance)}</span>
                  </li>
                ))}
              </ul>
              {isZoho && (
                <p className="mt-3 text-[11.5px] text-fg-subtle">
                  Balances as shown in Zoho Books.
                </p>
              )}
            </Card>
          )}
        </div>
      )}
    </>
  );
}

/** "Confirm your email" for owners who signed themselves up, until they click the link. */
function ConfirmEmailBanner({ email }: { email: string }) {
  const resend = trpc.selfSignup.resendEmailLink.useMutation();
  return (
    <div
      role="status"
      className="relative flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-warning/40 bg-warning/10 px-5 py-3"
    >
      <p className="text-[13.5px] text-fg">
        <span className="font-semibold">Confirm your email.</span> We sent a link to {email}.
      </p>
      {resend.isSuccess ? (
        <span className="text-[13px] font-semibold text-brand">Sent. Check your inbox.</span>
      ) : (
        <button
          type="button"
          onClick={() => resend.mutate()}
          disabled={resend.isPending}
          className="text-[13px] font-semibold text-brand hover:underline disabled:opacity-60"
        >
          {resend.isPending ? "Sending…" : "Resend link"}
        </button>
      )}
      {resend.error && <p className="w-full text-[12.5px] text-negative">{resend.error.message}</p>}
    </div>
  );
}

/** The first things to do after signing up at /signup. */
function NextSteps({ zohoConnected }: { zohoConnected: boolean }) {
  const utils = trpc.useUtils();
  const [hiding, setHiding] = useState(false);
  const hide = trpc.selfSignup.hideNextSteps.useMutation({
    onSuccess: () => utils.home.overview.invalidate(),
  });
  const team: Step = {
    title: "Add team members",
    body: "Choose what each person can see, draft and approve.",
    done: false,
    action: { label: "Add people", href: "/settings?tab=team" },
  };
  const steps: Step[] = zohoConnected
    ? [
        {
          title: "Raise your first invoice on WhatsApp",
          body: "Try “Invoice my client ₹25,000 for design work”.",
          done: false,
          action: WHATSAPP_NUMBER
            ? {
                label: "Open WhatsApp",
                href: whatsappLink("Invoice my client ₹25,000 for design work"),
                external: true,
              }
            : undefined,
        },
        team,
      ]
    : [
        {
          title: "Connect your accounting software",
          body: "pency.ai needs somewhere to save your invoices before it can send one.",
          done: false,
          action: { label: "Connect", href: "/settings?tab=integrations" },
        },
        {
          title: "Add your clients",
          body: "Type a GSTIN or upload a list.",
          done: false,
          action: { label: "Add clients", href: "/clients" },
        },
        team,
      ];
  return (
    <section className="relative rounded-2xl border border-border bg-surface p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold text-fg">Next steps</h2>
        <button
          type="button"
          onClick={() => {
            setHiding(true);
            hide.mutate();
          }}
          disabled={hiding}
          className="text-[12px] text-fg-muted hover:text-fg"
        >
          Hide
        </button>
      </div>
      <ol className="mt-2 divide-y divide-border">
        {steps.map((s, i) => (
          <SetupStep key={s.title} step={s} n={i + 1} />
        ))}
      </ol>
    </section>
  );
}

type Step = {
  title: string;
  body: string;
  done: boolean;
  action?: { label: string; href: string; external?: boolean };
};

function SetupStep({ step, n }: { step: Step; n: number }) {
  return (
    <li className="flex items-center gap-3 py-3 first:pt-1 last:pb-0">
      <span
        className={cn(
          "grid h-7 w-7 shrink-0 place-items-center rounded-full text-[12px] font-semibold",
          step.done ? "bg-brand-gradient text-white" : "border border-border-strong text-fg-muted",
        )}
        aria-hidden
      >
        {step.done ? <Check className="h-4 w-4" strokeWidth={3} /> : n}
      </span>
      <div className="min-w-0 flex-1">
        <p
          className={cn(
            "text-[13.5px] font-medium",
            step.done ? "text-fg-muted line-through decoration-fg-subtle/60" : "text-fg",
          )}
        >
          {step.title}
          {step.done && <span className="sr-only"> (done)</span>}
        </p>
        <p className="text-[12.5px] text-fg-muted">{step.body}</p>
      </div>
      {!step.done &&
        step.action &&
        (step.action.external ? (
          <a
            href={step.action.href}
            target="_blank"
            rel="noreferrer"
            className="shrink-0 rounded-lg bg-brand-gradient px-3.5 py-1.5 text-[12.5px] font-bold text-white hover:brightness-110"
          >
            {step.action.label}
          </a>
        ) : (
          <Link
            href={step.action.href}
            className="shrink-0 rounded-lg bg-brand-gradient px-3.5 py-1.5 text-[12.5px] font-bold text-white hover:brightness-110"
          >
            {step.action.label}
          </Link>
        ))}
    </li>
  );
}

function ToolCard({ tool }: { tool: (typeof TOOLS)[number] }) {
  const Icon = tool.icon;
  return (
    <article className="flex flex-col rounded-2xl border border-border bg-surface p-4 transition-colors hover:border-border-strong">
      <div className="flex items-center gap-2.5">
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand/10 text-brand">
          <Icon className="h-4 w-4" />
        </span>
        <h3 className="text-[13.5px] font-semibold text-fg">{tool.title}</h3>
      </div>
      <p className="mt-2 flex-1 text-[12.5px] leading-relaxed text-fg-muted">{tool.body}</p>
      <p className="mt-3 rounded-md bg-bg-subtle px-2.5 py-2 text-[12px] text-fg">
        <span className="text-fg-subtle">Try: </span>
        {tool.try}
      </p>
      <p className="mt-2 text-[11px] uppercase tracking-wider text-fg-subtle">{tool.where}</p>
    </article>
  );
}

function Row({ k, v, mono }: { k: string; v: string | null; mono?: boolean }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-fg-muted">{k}</dt>
      <dd
        className={cn("truncate text-right text-fg", mono && "font-mono text-[12px]")}
        title={v ?? undefined}
      >
        {v ?? <span className="text-fg-subtle">Not given</span>}
      </dd>
    </div>
  );
}

function HomeSkeleton() {
  return (
    <div className="mx-auto max-w-7xl animate-pulse space-y-5" role="status" aria-busy="true">
      <span className="sr-only">Loading your dashboard…</span>
      <div className="h-16 w-64 rounded-lg bg-bg-elevated" />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="h-[104px] rounded-2xl bg-bg-elevated" />
        ))}
      </div>
      <div className="h-72 rounded-lg bg-bg-elevated" />
    </div>
  );
}
