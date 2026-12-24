"use client";

/**
 * Building blocks shared by the customer portal pages (Home, Clients,
 * Invoices, Payments, Bills, Reports, Activity), in the landing page's look.
 */
import { ArrowDownRight, ArrowUpRight, Download, type LucideIcon, Search } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useEffect } from "react";
import type { InvoiceRecord } from "@/lib/dashboard/types";
import { trpc } from "@/lib/trpc/client";
import { cn } from "@/lib/utils";

// ── Data ───────────────────────────────────────────────────────────────────

const retry = (count: number, err: { data?: { code?: string } | null }) =>
  err.data?.code !== "UNAUTHORIZED" && count < 2;

/** The company's books (Zoho Books when connected, else pency.ai's records). */
export function useBooks() {
  const q = trpc.aggregate.get.useQuery(undefined, { staleTime: 5 * 60_000, retry });
  useSignedOutRedirect(q.error?.data?.code);
  return q;
}

/** Every client the company bills. */
export function useClientList() {
  const q = trpc.home.clients.useQuery(undefined, { staleTime: 5 * 60_000, retry });
  useSignedOutRedirect(q.error?.data?.code);
  return q;
}

/** A leftover cookie whose session ended gets past the proxy: send them to sign in. */
export function useSignedOutRedirect(code: string | undefined) {
  useEffect(() => {
    if (code === "UNAUTHORIZED") {
      window.location.href = `/login?callbackUrl=${encodeURIComponent(window.location.pathname)}`;
    }
  }, [code]);
}

// ── Formatting ─────────────────────────────────────────────────────────────

const INR = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
const INR_PAISE = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const INR_COMPACT = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  notation: "compact",
  maximumFractionDigits: 1,
});

/** ₹1,52,500 (or ₹1.5L when compact). */
export function inr(value: number, opts: { compact?: boolean; paise?: boolean } = {}) {
  if (opts.compact && Math.abs(value) >= 1000) return INR_COMPACT.format(value);
  return (opts.paise ? INR_PAISE : INR).format(value);
}

/** "1 invoice", "3 invoices". */
export function plural(n: number, one: string, many = `${one}s`) {
  return `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;
}

export function fmtDate(iso: string | null | undefined) {
  if (!iso) return "—";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export function timeAgo(iso: string) {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  return fmtDate(iso);
}

// ── Layout ─────────────────────────────────────────────────────────────────

export function Page({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className={cn("mx-auto space-y-5 pb-12", wide ? "max-w-7xl" : "max-w-6xl")}>
      {children}
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4 pt-1">
      <div className="min-w-0">
        {eyebrow && (
          <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-brand">
            {eyebrow}
          </p>
        )}
        <h1 className="mt-1 text-[26px] font-extrabold leading-tight tracking-tight text-fg">
          {title}
        </h1>
        {description && <div className="mt-1 text-[13.5px] text-fg-muted">{description}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Card({
  title,
  icon: Icon,
  action,
  children,
  className,
  bodyClassName,
}: {
  title?: ReactNode;
  icon?: LucideIcon;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn("rounded-2xl border border-border bg-surface", className)}>
      {(title || action) && (
        <div className="flex items-center justify-between gap-3 px-5 pt-4">
          {title && (
            <h2 className="flex items-center gap-2 text-[14.5px] font-semibold text-fg">
              {Icon && <Icon className="h-4 w-4 text-fg-muted" />}
              {title}
            </h2>
          )}
          {action && <div className="text-[12.5px]">{action}</div>}
        </div>
      )}
      <div className={cn("p-5", (title || action) && "pt-3", bodyClassName)}>{children}</div>
    </section>
  );
}

export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="font-medium text-brand hover:underline">
      {children}
    </Link>
  );
}

// ── Numbers ────────────────────────────────────────────────────────────────

export function StatTile({
  label,
  value,
  sub,
  icon: Icon,
  tone = "default",
  href,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  icon?: LucideIcon;
  tone?: "default" | "brand" | "warn" | "bad";
  href?: string;
}) {
  const body = (
    <>
      <p className="flex items-center gap-1.5 text-[12px] text-fg-muted">
        {Icon && <Icon className="h-3.5 w-3.5" />}
        {label}
      </p>
      <p
        className={cn(
          "mt-1.5 truncate text-[22px] font-bold tracking-tight tabular-nums",
          tone === "warn" ? "text-warning" : tone === "bad" ? "text-negative" : "text-fg",
        )}
      >
        {value}
      </p>
      {sub && <div className="mt-1 truncate text-[12px] text-fg-muted">{sub}</div>}
    </>
  );
  const cls = cn(
    "block rounded-2xl border bg-surface p-4",
    tone === "brand"
      ? "border-brand/50 shadow-[0_0_30px_-14px_rgba(37,211,102,0.6)]"
      : "border-border",
    href && "transition-colors hover:border-border-strong",
  );
  return href ? (
    <Link href={href} className={cls}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** ▲ 12% vs last month. `goodWhenUp` decides the colour. */
export function Delta({
  pct,
  goodWhenUp = true,
  suffix = "vs last month",
}: {
  pct: number | null;
  goodWhenUp?: boolean;
  suffix?: string;
}) {
  if (pct === null || !Number.isFinite(pct)) return <span>No data for last month</span>;
  const up = pct >= 0;
  const good = up === goodWhenUp;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className="inline-flex items-center gap-1">
      <span
        className={cn(
          "inline-flex items-center font-medium",
          good ? "text-brand" : "text-negative",
        )}
      >
        <Icon className="h-3.5 w-3.5" />
        {Math.abs(pct).toFixed(Math.abs(pct) < 10 ? 1 : 0)}%
      </span>
      <span>{suffix}</span>
    </span>
  );
}

// ── Invoice status ─────────────────────────────────────────────────────────

const STATUS: Record<InvoiceRecord["status"] | "overdue_calc", { label: string; cls: string }> = {
  paid: { label: "Paid", cls: "border-brand/30 bg-brand/10 text-brand" },
  partial: { label: "Part paid", cls: "border-info/30 bg-info/10 text-info" },
  sent: { label: "Unpaid", cls: "border-warning/30 bg-warning/10 text-warning" },
  overdue: { label: "Overdue", cls: "border-negative/30 bg-negative/10 text-negative" },
  overdue_calc: { label: "Overdue", cls: "border-negative/30 bg-negative/10 text-negative" },
  draft: { label: "Awaiting approval", cls: "border-border-strong bg-bg-subtle text-fg-muted" },
  void: { label: "Void", cls: "border-border bg-transparent text-fg-subtle line-through" },
};

/** The status a client would recognise: an unpaid invoice past its due date is overdue. */
export function invoiceStatus(inv: InvoiceRecord): keyof typeof STATUS {
  if ((inv.status === "sent" || inv.status === "partial") && inv.daysOverdue > 0)
    return "overdue_calc";
  return inv.status;
}

export function StatusPill({ inv }: { inv: InvoiceRecord }) {
  const s = STATUS[invoiceStatus(inv)];
  return (
    <span
      className={cn(
        "inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11.5px] font-semibold",
        s.cls,
      )}
    >
      {s.label}
    </span>
  );
}

// ── Controls ───────────────────────────────────────────────────────────────

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; count?: number; disabled?: boolean }[];
  label: string;
}) {
  return (
    <fieldset className="inline-flex flex-wrap gap-1 rounded-xl border border-border bg-bg-elevated p-1">
      <legend className="sr-only">{label}</legend>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            disabled={o.disabled}
            onClick={() => onChange(o.value)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40",
              on ? "bg-brand/15 text-brand" : "text-fg-muted hover:bg-bg-subtle hover:text-fg",
            )}
          >
            {o.label}
            {o.count !== undefined && (
              <span
                className={cn(
                  "rounded-full px-1.5 text-[11px] tabular-nums",
                  on ? "bg-brand/20" : "bg-bg-subtle text-fg-subtle",
                )}
              >
                {o.count}
              </span>
            )}
          </button>
        );
      })}
    </fieldset>
  );
}

export function SearchBox({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  label: string;
}) {
  return (
    <label className="relative block w-full sm:w-72">
      <span className="sr-only">{label}</span>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="h-9 w-full rounded-xl border border-border bg-bg-elevated pl-9 pr-3 text-[13px] text-fg placeholder:text-fg-subtle focus:border-brand/60"
      />
    </label>
  );
}

export function ExportButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-border bg-bg-elevated px-3 text-[12.5px] font-medium text-fg hover:bg-bg-subtle disabled:cursor-not-allowed disabled:opacity-40"
    >
      <Download className="h-3.5 w-3.5" /> Download CSV
    </button>
  );
}

// ── Tables ─────────────────────────────────────────────────────────────────

export function DataTable({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className="w-full min-w-[640px] border-collapse text-[13px]">
        {children}
      </table>
    </div>
  );
}

export function Th({
  children,
  right,
  className,
}: {
  children?: ReactNode;
  right?: boolean;
  className?: string;
}) {
  return (
    <th
      scope="col"
      className={cn(
        "border-b border-border px-3 pb-2.5 pt-1 font-mono text-[10.5px] font-medium uppercase tracking-[0.1em] text-fg-subtle first:pl-0 last:pr-0",
        right ? "text-right" : "text-left",
        className,
      )}
    >
      {children}
    </th>
  );
}

export function Td({
  children,
  right,
  className,
  mono,
}: {
  children?: ReactNode;
  right?: boolean;
  className?: string;
  mono?: boolean;
}) {
  return (
    <td
      className={cn(
        "border-b border-border/70 px-3 py-2.5 align-middle first:pl-0 last:pr-0",
        right && "text-right tabular-nums",
        mono && "font-mono text-[12px]",
        className,
      )}
    >
      {children}
    </td>
  );
}

// ── States ─────────────────────────────────────────────────────────────────

export function EmptyState({
  icon: Icon,
  title,
  body,
  action,
}: {
  icon: LucideIcon;
  title: string;
  body: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center px-6 py-10 text-center">
      <span className="grid h-11 w-11 place-items-center rounded-xl bg-brand/10 text-brand">
        <Icon className="h-5 w-5" />
      </span>
      <p className="mt-3 text-[14px] font-semibold text-fg">{title}</p>
      <p className="mt-1 max-w-md text-[13px] leading-relaxed text-fg-muted">{body}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function PrimaryLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="inline-flex items-center gap-1.5 rounded-lg bg-brand-gradient px-3.5 py-2 text-[12.5px] font-bold text-white hover:brightness-110"
    >
      {children}
    </Link>
  );
}

/** Where the numbers come from, and how fresh they are. */
export function SourceNote({
  source,
  generatedAt,
}: {
  source: "zoho" | "db";
  generatedAt?: string;
}) {
  return (
    <p className="inline-flex flex-wrap items-center gap-1.5 text-[12px] text-fg-subtle">
      <span
        className={cn("h-1.5 w-1.5 rounded-full", source === "zoho" ? "bg-brand" : "bg-fg-subtle")}
        aria-hidden
      />
      {source === "zoho" ? (
        <>From Zoho Books{generatedAt && ` · updated ${timeAgo(generatedAt)}`}</>
      ) : (
        <>
          From what pency.ai has recorded ·{" "}
          <Link
            href="/settings?tab=integrations"
            className="font-medium text-brand hover:underline"
          >
            connect Zoho Books
          </Link>{" "}
          to see all your books
        </>
      )}
    </p>
  );
}

export function LoadError({ what }: { what: string }) {
  return (
    <div className="rounded-2xl border border-border bg-surface p-6 text-[13.5px] text-fg-muted">
      Your {what} didn’t load. Refresh the page to try again.
    </div>
  );
}

export function PageSkeleton({ label }: { label: string }) {
  return (
    <div className="mx-auto max-w-6xl animate-pulse space-y-5" role="status" aria-busy="true">
      <span className="sr-only">Loading {label}…</span>
      <div className="h-14 w-64 rounded-lg bg-bg-elevated" />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-24 rounded-2xl bg-bg-elevated" />
        ))}
      </div>
      <div className="h-80 rounded-2xl bg-bg-elevated" />
    </div>
  );
}
