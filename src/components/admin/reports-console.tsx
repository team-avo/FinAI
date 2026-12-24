"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { keepPreviousData } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Building2,
  ChevronLeft,
  ChevronRight,
  Download,
  IndianRupee,
  Info,
  RefreshCw,
  Search,
  TrendingDown,
  TrendingUp,
  UserPlus,
  Wallet,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { inPeriod, PERIOD_KINDS, type PeriodKind } from "@/lib/admin/periods";
import {
  csvCell,
  type Dir,
  type Sort,
  type SortKey,
  sortRows,
  tenure,
} from "@/lib/admin/report-table";
import { PLAN_IDS, type PlanId } from "@/lib/signups/rules";
import { trpc } from "@/lib/trpc/client";
import type { AppRouter } from "@/lib/trpc/root";
import a from "./admin.module.css";
import { PLAN, PlanBadge } from "./plan-badge";
import r from "./reports.module.css";

type Report = inferRouterOutputs<AppRouter>["admin"]["reports"]["companies"];
type Row = Report["rows"][number];
type PlanFilter = PlanId | "none" | undefined;

const KIND_LABEL: Record<PeriodKind, string> = {
  month: "Month",
  quarter: "Quarter",
  half: "Half year",
  year: "Year",
  all: "All time",
};

/** The way a column sorts first when its header is clicked. */
const FIRST_DIR: Record<SortKey, Dir> = {
  name: "asc",
  plan: "desc",
  since: "desc",
  members: "desc",
  revenue: "desc",
  lifetime: "desc",
};

const SORTS: { key: SortKey; dir: Dir; label: string }[] = [
  { key: "name", dir: "asc", label: "Company A–Z" },
  { key: "name", dir: "desc", label: "Company Z–A" },
  { key: "revenue", dir: "desc", label: "Revenue: high to low" },
  { key: "revenue", dir: "asc", label: "Revenue: low to high" },
  { key: "lifetime", dir: "desc", label: "Lifetime revenue: high to low" },
  { key: "lifetime", dir: "asc", label: "Lifetime revenue: low to high" },
  { key: "since", dir: "desc", label: "Newest customers first" },
  { key: "since", dir: "asc", label: "Oldest customers first" },
  { key: "plan", dir: "desc", label: "Plan: Exclusive first" },
  { key: "plan", dir: "asc", label: "Plan: Basic first" },
  { key: "members", dir: "desc", label: "Most people" },
  { key: "members", dir: "asc", label: "Fewest people" },
];

const IST = "Asia/Kolkata";
const day = (d: Date) =>
  new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: IST }).format(d);
const rupees = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
const exact = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });

/** An amount, or ₹XX until payments are connected. */
function Money({ value, live, precise }: { value: number; live: boolean; precise?: boolean }) {
  if (!live) {
    return (
      <span className={r.xx} title="Shows the real amount once payments are connected">
        ₹XX
      </span>
    );
  }
  return <>{(precise ? exact : rupees).format(value)}</>;
}

function downloadCsv(rows: Row[], live: boolean, periodLabel: string) {
  const head = [
    "Company",
    "Plan",
    "Owner",
    "Owner email",
    "GSTIN",
    "City",
    "State",
    "People",
    "WhatsApp numbers",
    "Customer since",
    `Revenue (${periodLabel})`,
    "Lifetime revenue",
    "Last payment",
  ];
  const lines = rows.map((x) =>
    [
      x.name,
      x.plan ? PLAN[x.plan].label : "",
      x.ownerName,
      x.ownerEmail,
      x.gstin,
      x.city,
      x.state,
      x.members,
      x.numbers,
      day(x.since),
      live ? x.revenue.toFixed(2) : "",
      live ? x.lifetime.toFixed(2) : "",
      x.lastPaidAt ? day(x.lastPaidAt) : "",
    ]
      .map(csvCell)
      .join(","),
  );
  const blob = new Blob([`\uFEFF${[head.map(csvCell).join(","), ...lines].join("\r\n")}`], {
    type: "text/csv;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `finai-customers-${periodLabel.replace(/[^\w-]+/g, "-").toLowerCase()}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ReportsConsole() {
  const [kind, setKind] = useState<PeriodKind>("month");
  const [offset, setOffset] = useState(0);
  const [searchText, setSearchText] = useState("");
  const [search, setSearch] = useState("");
  const [plan, setPlan] = useState<PlanFilter>();
  const [onlyNew, setOnlyNew] = useState(false);
  const [chosenSort, setChosenSort] = useState<Sort | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setSearch(searchText.trim().toLowerCase()), 200);
    return () => clearTimeout(t);
  }, [searchText]);

  const report = trpc.admin.reports.companies.useQuery(
    { kind, offset },
    { placeholderData: keepPreviousData, refetchInterval: 120_000 },
  );
  const data = report.data;
  const live = data?.paymentsLive ?? false;
  const period = data?.period;
  // Until a column is picked: highest revenue first once there is revenue, else A–Z.
  const sort = useMemo<Sort>(
    () => chosenSort ?? (live ? { key: "revenue", dir: "desc" } : { key: "name", dir: "asc" }),
    [chosenSort, live],
  );

  const rows = data?.rows ?? [];
  const isNew = (x: Row) => Boolean(period && kind !== "all" && inPeriod(period, x.since));

  const shown = useMemo(() => {
    const filtered = rows.filter((x) => {
      if (plan === "none" ? x.plan !== null : plan && x.plan !== plan) return false;
      if (onlyNew && !(period && kind !== "all" && inPeriod(period, x.since))) return false;
      if (!search) return true;
      return [x.name, x.ownerName, x.ownerEmail, x.gstin, x.city, x.state].some((v) =>
        v?.toLowerCase().includes(search),
      );
    });
    return sortRows(filtered, sort);
  }, [rows, plan, onlyNew, period, kind, search, sort]);

  const totals = useMemo(() => {
    const revenue = rows.reduce((s, x) => s + x.revenue, 0);
    const lifetime = rows.reduce((s, x) => s + x.lifetime, 0);
    const paying = rows.filter((x) => x.revenue > 0).length;
    const payingEver = rows.filter((x) => x.lifetime > 0).length;
    const fresh =
      period && kind !== "all" ? rows.filter((x) => inPeriod(period, x.since)).length : 0;
    const plans = Object.fromEntries(PLAN_IDS.map((p) => [p, 0])) as Record<PlanId, number>;
    let noPlan = 0;
    for (const x of rows) {
      if (x.plan) plans[x.plan] += 1;
      else noPlan += 1;
    }
    return { revenue, lifetime, paying, payingEver, fresh, plans, noPlan };
  }, [rows, period, kind]);

  const shownRevenue = shown.reduce((s, x) => s + x.revenue, 0);
  const shownLifetime = shown.reduce((s, x) => s + x.lifetime, 0);
  const filtered = Boolean(plan || onlyNew || search);

  const pickKind = (k: PeriodKind) => {
    setKind(k);
    setOffset(0);
    if (k === "all") setOnlyNew(false);
  };

  const clickHeader = (key: SortKey) =>
    setChosenSort(
      sort.key === key
        ? { key, dir: sort.dir === "asc" ? "desc" : "asc" }
        : { key, dir: FIRST_DIR[key] },
    );

  const openRow = (x: Row) => {
    opener.current = document.querySelector<HTMLElement>(`[data-org="${x.id}"]`);
    setSelected(x.id);
  };

  const header = (key: SortKey, label: string, right = false, title?: string) => {
    const on = sort.key === key;
    const Icon = on ? (sort.dir === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown;
    return (
      <th
        title={title}
        className={right ? a.right : undefined}
        aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
      >
        <button
          type="button"
          className={`${r.sortBtn} ${on ? r.sortOn : ""}`}
          onClick={() => clickHeader(key)}
        >
          {label}
          <Icon size={12} />
        </button>
      </th>
    );
  };

  const prev = data?.previous;
  let revenueFoot: ReactNode = "Fills in once payments are connected";
  if (live && kind === "all") revenueFoot = "Everything paid so far";
  else if (live && prev) {
    if (prev.revenue === 0) {
      revenueFoot = totals.revenue > 0 ? `Up from ₹0 in ${prev.label}` : `Same as ${prev.label}`;
    } else {
      const change = ((totals.revenue - prev.revenue) / prev.revenue) * 100;
      const Trend = change >= 0 ? TrendingUp : TrendingDown;
      revenueFoot = (
        <span className={`${r.foot} ${change >= 0 ? r.up : r.down}`}>
          <Trend size={13} />
          {Math.abs(change).toFixed(0)}% vs {prev.label}
        </span>
      );
    }
  }

  const tiles: {
    label: string;
    icon: typeof Wallet;
    tone: string;
    value: ReactNode;
    foot: ReactNode;
  }[] = [
    {
      label: kind === "all" ? "Total revenue" : `Revenue · ${period?.label ?? ""}`,
      icon: IndianRupee,
      tone: r.tGreen,
      value: data ? <Money value={totals.revenue} live={live} /> : "–",
      foot: revenueFoot,
    },
    {
      label: "Lifetime revenue",
      icon: Wallet,
      tone: r.tBlue,
      value: data ? <Money value={totals.lifetime} live={live} /> : "–",
      foot: live
        ? `${totals.payingEver} paying customer${totals.payingEver === 1 ? "" : "s"} so far`
        : "Fills in once payments are connected",
    },
    {
      label: "Customers",
      icon: Building2,
      tone: r.tFg,
      value: data ? rows.length : "–",
      foot:
        kind === "all"
          ? "Every company on pency.ai"
          : `${totals.fresh} joined in ${period?.label ?? "this period"}`,
    },
    {
      label: "Paying customers",
      icon: UserPlus,
      tone: r.tAmber,
      value: data ? live ? totals.paying : <span className={r.xx}>XX</span> : "–",
      foot: live
        ? `of ${rows.length} paid in ${kind === "all" ? "total" : (period?.label ?? "this period")}`
        : "Fills in once payments are connected",
    },
  ];

  return (
    <div className={a.page}>
      <header className={a.pageHead}>
        <div>
          <p className={a.crumb}>Reports</p>
          <h1 className={a.h1}>Customers and revenue</h1>
          <p className={a.sub}>
            Every company on pency.ai, its plan, how long it has been with us and what it has paid.
          </p>
        </div>
        <div className={`${r.tools} ${r.headTools}`}>
          <button
            type="button"
            className={a.btnGhost}
            onClick={() => report.refetch()}
            disabled={report.isFetching}
          >
            <RefreshCw size={15} className={report.isFetching ? a.spin : undefined} />
            Refresh
          </button>
          <button
            type="button"
            className={a.btnGhost}
            disabled={!shown.length || !period}
            onClick={() => period && downloadCsv(shown, live, period.label)}
          >
            <Download size={15} />
            Export CSV
          </button>
        </div>
      </header>

      <div className={r.periodBar}>
        <fieldset className={a.segment}>
          <legend className={a.srOnly}>Period</legend>
          {PERIOD_KINDS.map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              className={kind === k ? a.segOn : undefined}
              onClick={() => pickKind(k)}
            >
              {KIND_LABEL[k]}
            </button>
          ))}
        </fieldset>
        {kind !== "all" && (
          <div className={r.stepper}>
            <button
              type="button"
              className={a.iconBtn}
              aria-label={`Previous ${KIND_LABEL[kind].toLowerCase()}`}
              onClick={() => setOffset((o) => o - 1)}
            >
              <ChevronLeft size={16} />
            </button>
            <span className={r.stepLabel} aria-live="polite">
              <b>{period?.label ?? "…"}</b>
              <small>
                {[period?.range, offset === 0 ? "Current" : null].filter(Boolean).join(" · ")}
              </small>
            </span>
            <button
              type="button"
              className={a.iconBtn}
              aria-label={`Next ${KIND_LABEL[kind].toLowerCase()}`}
              disabled={offset >= 0}
              onClick={() => setOffset((o) => Math.min(0, o + 1))}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        )}
      </div>

      {data && !live && (
        <p className={r.notice}>
          <Info size={16} />
          <span>
            <b>Revenue shows ₹XX until payments are connected.</b> Once the payment gateway records
            the first payment, every amount on this page fills in by itself.
          </span>
        </p>
      )}

      <section className={`${a.tiles} ${r.tiles}`} aria-label="Summary">
        {tiles.map((t) => {
          const Icon = t.icon;
          return (
            <div key={t.label} className={`${a.tile} ${r.tileStatic} ${t.tone}`}>
              <span className={a.tileTop}>
                <span className={a.tileIcon}>
                  <Icon size={16} />
                </span>
                {t.label}
              </span>
              <span className={a.tileValue}>{t.value}</span>
              <span className={a.tileFoot}>{t.foot}</span>
            </div>
          );
        })}
      </section>

      <section className={a.panel}>
        <div className={a.toolbar}>
          <label className={a.search}>
            <Search size={16} aria-hidden="true" />
            <span className={a.srOnly}>Search companies</span>
            <input
              type="search"
              value={searchText}
              placeholder="Search company, owner, email, GSTIN or city"
              onChange={(e) => setSearchText(e.target.value)}
            />
          </label>
          <div className={r.tools}>
            <fieldset className={a.segment}>
              <legend className={a.srOnly}>Plan</legend>
              {([undefined, ...PLAN_IDS, "none"] as PlanFilter[]).map((p) => (
                <button
                  key={p ?? "all"}
                  type="button"
                  aria-pressed={plan === p}
                  className={plan === p ? a.segOn : undefined}
                  onClick={() => setPlan(p)}
                >
                  {p === undefined ? "All plans" : p === "none" ? "No plan" : PLAN[p].label}
                  {data && (
                    <span className={a.segCount}>
                      {p === undefined
                        ? rows.length
                        : p === "none"
                          ? totals.noPlan
                          : totals.plans[p]}
                    </span>
                  )}
                </button>
              ))}
            </fieldset>
            {kind !== "all" && (
              <button
                type="button"
                className={`${r.chip} ${onlyNew ? r.chipOn : ""}`}
                aria-pressed={onlyNew}
                onClick={() => setOnlyNew((v) => !v)}
              >
                <UserPlus size={15} />
                Joined in {period?.label ?? "period"}
              </button>
            )}
            <label>
              <span className={a.srOnly}>Sort by</span>
              <select
                className={r.select}
                value={`${sort.key}:${sort.dir}`}
                onChange={(e) => {
                  const [key, dir] = e.target.value.split(":") as [SortKey, Dir];
                  setChosenSort({ key, dir });
                }}
              >
                {SORTS.map((s) => (
                  <option key={`${s.key}:${s.dir}`} value={`${s.key}:${s.dir}`}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        <div className={a.tableWrap}>
          <table className={a.table}>
            <thead>
              <tr>
                {header("name", "Company")}
                {header("plan", "Plan")}
                <th>Owner</th>
                {header("members", "People")}
                {header("since", "Customer since")}
                {header(
                  "revenue",
                  "Revenue",
                  true,
                  kind === "all" ? "All revenue" : `Revenue in ${period?.label ?? "this period"}`,
                )}
                {header("lifetime", "Lifetime", true)}
              </tr>
            </thead>
            <tbody aria-busy={report.isLoading}>
              {report.isLoading &&
                Array.from({ length: 6 }, (_, i) => (
                  <tr key={i} className={a.skeletonRow}>
                    {Array.from({ length: 7 }, (_, j) => (
                      <td key={j}>
                        <span className={a.skeleton} />
                      </td>
                    ))}
                  </tr>
                ))}
              {shown.map((x) => (
                <tr key={x.id} className={a.row} onClick={() => openRow(x)}>
                  <td className={r.companyCell}>
                    <button
                      type="button"
                      className={a.rowOpen}
                      data-org={x.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        openRow(x);
                      }}
                    >
                      {x.name}
                    </button>
                    {isNew(x) && <span className={r.newTag}>New</span>}
                    <span className={a.cellSub}>
                      {[x.city, x.state].filter(Boolean).join(", ") || "No location"}
                    </span>
                    {x.gstin && <span className={`${a.cellSub} ${a.mono}`}>{x.gstin}</span>}
                  </td>
                  <td>
                    {x.plan ? (
                      <PlanBadge plan={x.plan} />
                    ) : (
                      <span className={r.noPlan}>Not set</span>
                    )}
                  </td>
                  <td className={a.clip}>
                    {x.ownerName ?? <span className={a.none}>No owner yet</span>}
                    {x.ownerEmail && (
                      <span className={a.cellSub} title={x.ownerEmail}>
                        {x.ownerEmail}
                      </span>
                    )}
                  </td>
                  <td className={r.num}>
                    {x.members} {x.members === 1 ? "login" : "logins"}
                    <span className={a.cellSub}>
                      {x.numbers} WhatsApp {x.numbers === 1 ? "number" : "numbers"}
                    </span>
                  </td>
                  <td title={day(x.since)}>
                    {day(x.since)}
                    <span className={a.cellSub}>{tenure(x.since)}</span>
                  </td>
                  <td className={`${a.right} ${r.num}`}>
                    <Money value={x.revenue} live={live} />
                  </td>
                  <td className={`${a.right} ${r.num}`}>
                    <Money value={x.lifetime} live={live} />
                    {x.lastPaidAt && (
                      <span className={a.cellSub}>Last paid {day(x.lastPaidAt)}</span>
                    )}
                  </td>
                </tr>
              ))}
              {shown.length > 1 && (
                <tr className={r.totalRow}>
                  <td colSpan={5}>
                    Total for {shown.length} {filtered ? "matching " : ""}companies
                  </td>
                  <td className={`${a.right} ${r.num}`}>
                    <Money value={shownRevenue} live={live} />
                  </td>
                  <td className={`${a.right} ${r.num}`}>
                    <Money value={shownLifetime} live={live} />
                  </td>
                </tr>
              )}
            </tbody>
          </table>

          {report.isError && (
            <div className={a.empty}>
              <p>Couldn't load the report.</p>
              <small>{report.error.message}</small>
            </div>
          )}
          {data && shown.length === 0 && (
            <div className={a.empty}>
              <Building2 size={28} />
              <p>{filtered ? "No companies match these filters." : "No companies yet."}</p>
              <small>
                {filtered
                  ? "Try a different plan, period or search."
                  : "Companies show up here once their sign-up is approved."}
              </small>
            </div>
          )}
        </div>
      </section>

      <CompanyDrawer
        orgId={selected}
        kind={kind}
        offset={offset}
        onClose={() => setSelected(null)}
        onCloseAutoFocus={(e) => {
          // Radix only returns focus to a <Dialog.Trigger>; this drawer has none.
          e.preventDefault();
          if (opener.current?.isConnected) opener.current.focus();
        }}
      />
    </div>
  );
}

/* ───────── one company ───────── */

const ROLE_LABEL: Record<string, string> = {
  owner: "Owner",
  accountant: "Accountant",
  viewer: "Viewer",
};

function CompanyDrawer({
  orgId,
  kind,
  offset,
  onClose,
  onCloseAutoFocus,
}: {
  orgId: string | null;
  kind: PeriodKind;
  offset: number;
  onClose: () => void;
  onCloseAutoFocus: (e: Event) => void;
}) {
  const detail = trpc.admin.reports.company.useQuery(
    { orgId: orgId ?? "", kind, offset },
    { enabled: orgId !== null },
  );
  const d = orgId ? detail.data : undefined;
  const live = d?.paymentsLive ?? false;

  return (
    <Dialog.Root
      open={orgId !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {/* Rendered in place, not portalled, so it keeps the portal's colours and fonts. */}
      <Dialog.Overlay className={a.overlay} />
      <Dialog.Content className={a.drawer} onCloseAutoFocus={onCloseAutoFocus}>
        <div className={a.drawerHead}>
          <div className={a.drawerTitle}>
            {d?.company.plan && <PlanBadge plan={d.company.plan} />}
            <Dialog.Title className={a.h2}>{d?.company.name ?? "Loading…"}</Dialog.Title>
            <Dialog.Description className={a.sub}>
              {d
                ? `Customer since ${day(d.company.since)} · ${tenure(d.company.since)}`
                : "Fetching this company's details."}
            </Dialog.Description>
          </div>
          <Dialog.Close className={a.iconBtn} aria-label="Close">
            <X size={18} />
          </Dialog.Close>
        </div>

        <div className={a.drawerBody}>
          {detail.isError && (
            <div className={a.empty}>
              <p>Couldn't load this company.</p>
              <small>{detail.error.message}</small>
            </div>
          )}
          {d && (
            <>
              <section className={a.block}>
                <h3 className={a.blockTitle}>Revenue from {d.company.name}</h3>
                <div className={r.stats}>
                  <div className={r.stat}>
                    <small>{kind === "all" ? "All time" : d.period.label}</small>
                    <b>
                      <Money value={d.revenue.period} live={live} />
                    </b>
                  </div>
                  <div className={r.stat}>
                    <small>This financial year</small>
                    <b>
                      <Money value={d.revenue.fy} live={live} />
                    </b>
                  </div>
                  <div className={r.stat}>
                    <small>Lifetime</small>
                    <b>
                      <Money value={d.revenue.lifetime} live={live} />
                    </b>
                  </div>
                  <div className={r.stat}>
                    <small>Payments</small>
                    <b>{live ? d.revenue.payments : <span className={r.xx}>XX</span>}</b>
                  </div>
                </div>
              </section>

              <section className={a.block}>
                <h3 className={a.blockTitle}>Last 12 months</h3>
                <ul className={r.months}>
                  {[...d.revenue.months].reverse().map((m) => (
                    <li key={m.key}>
                      <span>{m.label}</span>
                      <span>
                        <Money value={m.amount} live={live} />
                      </span>
                    </li>
                  ))}
                </ul>
              </section>

              <PlanBlock
                orgId={d.company.id}
                ownPlan={d.company.ownPlan}
                signupPlan={d.signup?.plan ?? null}
              />

              <section className={a.block}>
                <h3 className={a.blockTitle}>Company</h3>
                <dl className={a.dl}>
                  {(
                    [
                      [
                        "GSTIN",
                        d.company.gstin && <span className={a.mono}>{d.company.gstin}</span>,
                      ],
                      ["Location", [d.company.city, d.company.state].filter(Boolean).join(", ")],
                      [
                        "Contact",
                        d.signup &&
                          `${d.signup.contactName}${d.signup.contactRole ? `, ${d.signup.contactRole}` : ""}`,
                      ],
                      ["Email", d.signup?.email ?? d.company.email],
                      ["Phone", d.signup?.phone ?? d.company.phone],
                      ["Business type", d.signup?.businessType],
                      ["Books", d.signup?.accountingSoftware],
                      ["Signed up", d.signup && day(d.signup.signedUpAt)],
                    ] as [string, ReactNode][]
                  ).map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v || <span className={a.none}>Not given</span>}</dd>
                    </div>
                  ))}
                </dl>
              </section>

              <section className={a.block}>
                <h3 className={a.blockTitle}>
                  People ({d.people.length}) · WhatsApp ({d.numbers.length})
                </h3>
                <ul className={r.list}>
                  {d.people.map((p) => (
                    <li key={p.email}>
                      <span>
                        {p.name}
                        <small>{p.email}</small>
                      </span>
                      <span className={r.role}>{ROLE_LABEL[p.role] ?? p.role}</span>
                    </li>
                  ))}
                  {d.numbers.map((n) => (
                    <li key={n.phone + n.linkedAt.toISOString()}>
                      <span>
                        WhatsApp {n.phone}
                        <small>Linked {day(n.linkedAt)}</small>
                      </span>
                      <span className={r.role}>{n.canInvoice ? "Full access" : "Expenses"}</span>
                    </li>
                  ))}
                  {!d.people.length && !d.numbers.length && (
                    <li>
                      <span className={a.none}>No one has signed in yet.</span>
                    </li>
                  )}
                </ul>
              </section>

              <section className={a.block}>
                <h3 className={a.blockTitle}>Payments</h3>
                {d.payments.length ? (
                  <ul className={r.list}>
                    {d.payments.map((p) => (
                      <li key={p.id}>
                        <span>
                          {exact.format(p.amount)}
                          {p.currency !== "INR" && ` ${p.currency}`}
                          <small>
                            {day(p.paidAt)} · {p.provider}
                            {p.plan && ` · ${PLAN[p.plan].label}`}
                            {p.providerRef && (
                              <>
                                {" · "}
                                <span className={a.mono}>{p.providerRef}</span>
                              </>
                            )}
                          </small>
                        </span>
                        <span className={`${r.role} ${r[p.status]}`}>{p.status}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className={r.hint}>
                    {live
                      ? "No payments from this company yet."
                      : "No payments yet. They appear here once the payment gateway is connected."}
                  </p>
                )}
              </section>
            </>
          )}
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}

/** The company's plan, which the team can change here. */
function PlanBlock({
  orgId,
  ownPlan,
  signupPlan,
}: {
  orgId: string;
  ownPlan: PlanId | null;
  signupPlan: PlanId | null;
}) {
  const utils = trpc.useUtils();
  // "" means no plan of its own: the sign-up's applies, if there is one.
  const [choice, setChoice] = useState<string>(ownPlan ?? "");
  useEffect(() => setChoice(ownPlan ?? ""), [ownPlan]);
  const setPlan = trpc.admin.reports.setPlan.useMutation({
    onSuccess: async (res) => {
      toast.success(
        res.plan ? `Plan changed to ${PLAN[res.plan].label}.` : "Plan set back to the sign-up's.",
      );
      await Promise.all([
        utils.admin.reports.companies.invalidate(),
        utils.admin.reports.company.invalidate({ orgId }),
      ]);
    },
    onError: (err) => toast.error(err.message || "Couldn't change the plan."),
  });

  const next = choice === "" ? null : (choice as PlanId);
  const unchanged = next === ownPlan;

  return (
    <section className={a.block}>
      <h3 className={a.blockTitle}>Plan</h3>
      <div className={r.planForm}>
        <label>
          <span className={a.srOnly}>Plan</span>
          <select
            className={r.select}
            value={choice}
            onChange={(e) => setChoice(e.target.value)}
            disabled={setPlan.isPending}
          >
            {PLAN_IDS.map((p) => (
              <option key={p} value={p}>
                {PLAN[p].label}
              </option>
            ))}
            {(ownPlan === null || signupPlan) && (
              <option value="">
                {signupPlan ? `Same as sign-up (${PLAN[signupPlan].label})` : "Not set"}
              </option>
            )}
          </select>
        </label>
        <button
          type="button"
          className={a.btnPrimary}
          disabled={unchanged || setPlan.isPending}
          onClick={() => setPlan.mutate({ orgId, plan: next })}
        >
          {setPlan.isPending ? "Saving…" : "Save plan"}
        </button>
      </div>
      <p className={r.hint}>
        {ownPlan
          ? signupPlan && signupPlan !== ownPlan
            ? `Set by the pency.ai team. They chose ${PLAN[signupPlan].label} when signing up.`
            : "Set by the pency.ai team."
          : signupPlan
            ? "From their sign-up. Change it here when they move plans."
            : "No plan yet. Pick one so it shows in reports and on WhatsApp."}
      </p>
    </section>
  );
}
