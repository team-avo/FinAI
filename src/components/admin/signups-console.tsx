"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { keepPreviousData } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import {
  BadgeCheck,
  Ban,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Copy,
  Crown,
  Inbox,
  Link2,
  Mail,
  MailCheck,
  MessageCircle,
  Phone,
  PhoneCall,
  RefreshCw,
  Rocket,
  Search,
  Send,
  Sprout,
  TriangleAlert,
  UserCheck,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { PLAN_IDS, type PlanId, SIGNUP_STATUSES, type SignupStatus } from "@/lib/signups/rules";
import { trpc } from "@/lib/trpc/client";
import type { AppRouter } from "@/lib/trpc/root";
import a from "./admin.module.css";

type Row = inferRouterOutputs<AppRouter>["admin"]["signups"]["list"]["rows"][number];

const PLAN: Record<PlanId, { label: string; icon: typeof Sprout; tone: string }> = {
  basic: { label: "Basic", icon: Sprout, tone: a.planBasic },
  pro: { label: "Pro", icon: Rocket, tone: a.planPro },
  exclusive: { label: "Exclusive", icon: Crown, tone: a.planExclusive },
};

const STATUS: Record<
  SignupStatus,
  { label: string; verb: string; hint: string; icon: typeof Sprout; tone: string }
> = {
  new: {
    label: "New",
    verb: "Marked as new",
    hint: "Waiting for a call",
    icon: CircleDot,
    tone: a.stNew,
  },
  contacted: {
    label: "Contacted",
    verb: "Marked as contacted",
    hint: "Spoken to",
    icon: PhoneCall,
    tone: a.stContacted,
  },
  approved: {
    label: "Approved",
    verb: "Approved",
    hint: "Account created",
    icon: BadgeCheck,
    tone: a.stApproved,
  },
  rejected: {
    label: "Rejected",
    verb: "Marked as rejected",
    hint: "Not a fit",
    icon: Ban,
    tone: a.stRejected,
  },
};

/** Statuses the team sets by hand; "approved" only comes from Approve. */
const MANUAL_STATUSES = ["new", "contacted", "rejected"] as const;
type ManualStatus = (typeof MANUAL_STATUSES)[number];

const IST = "Asia/Kolkata";
const fullDate = (d: Date) =>
  new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: IST,
  }).format(d);
const shortDate = (d: Date) =>
  new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: IST }).format(d);

function ago(d: Date) {
  const mins = Math.round((Date.now() - d.getTime()) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return shortDate(d);
}

function PlanBadge({ plan }: { plan: PlanId }) {
  const p = PLAN[plan];
  const Icon = p.icon;
  return (
    <span className={`${a.plan} ${p.tone}`}>
      <Icon size={13} />
      {p.label}
    </span>
  );
}

function StatusBadge({ status }: { status: SignupStatus }) {
  const s = STATUS[status];
  const Icon = s.icon;
  return (
    <span className={`${a.status} ${s.tone}`}>
      <Icon size={13} />
      {s.label}
    </span>
  );
}

export function SignupsConsole() {
  const [status, setStatus] = useState<SignupStatus | undefined>();
  const [plan, setPlan] = useState<PlanId | undefined>();
  const [searchText, setSearchText] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Row | null>(null);
  // The row's company button, so focus can go back to it when the drawer closes.
  const opener = useRef<HTMLElement | null>(null);
  const openRow = (r: Row) => {
    opener.current = document.querySelector<HTMLElement>(`[data-signup="${r.id}"]`);
    setSelected(r);
  };

  // Search as they type, without a request per keystroke.
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchText.trim()), 250);
    return () => clearTimeout(t);
  }, [searchText]);

  // Any change of filter starts again from the first page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on filter change
  useEffect(() => setPage(1), [status, plan, search]);

  const summary = trpc.admin.signups.summary.useQuery(undefined, { refetchInterval: 60_000 });
  const list = trpc.admin.signups.list.useQuery(
    { status, plan, search: search || undefined, page },
    { placeholderData: keepPreviousData, refetchInterval: 60_000 },
  );

  const s = summary.data;
  const total = list.data?.total ?? 0;
  const pageSize = list.data?.pageSize ?? 25;
  const from = total ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(page * pageSize, total);
  const filtered = Boolean(status || plan || search);

  const tiles: { key: SignupStatus | undefined; label: string; value?: number; foot: ReactNode }[] =
    [
      {
        key: undefined,
        label: "All sign-ups",
        value: s?.total,
        foot: s ? `${s.lastWeek} in the last 7 days` : "",
      },
      ...SIGNUP_STATUSES.map((k) => ({
        key: k,
        label: STATUS[k].label,
        value: s?.statuses[k],
        foot:
          k === "approved" && s?.total
            ? `${Math.round((s.statuses.approved / s.total) * 100)}% of all sign-ups`
            : STATUS[k].hint,
      })),
    ];

  return (
    <div className={a.page}>
      <header className={a.pageHead}>
        <div>
          <p className={a.crumb}>Customers</p>
          <h1 className={a.h1}>Company sign-ups</h1>
          <p className={a.sub}>Every company that signed up on the FinAI landing page.</p>
        </div>
        <button
          type="button"
          className={a.btnGhost}
          onClick={() => {
            summary.refetch();
            list.refetch();
          }}
          disabled={list.isFetching}
        >
          <RefreshCw size={15} className={list.isFetching ? a.spin : undefined} />
          Refresh
        </button>
      </header>

      <section className={a.tiles} aria-label="Sign-ups by status">
        {tiles.map((t) => {
          const active = status === t.key;
          const Icon = t.key ? STATUS[t.key].icon : Inbox;
          return (
            <button
              key={t.label}
              type="button"
              className={`${a.tile} ${t.key ? STATUS[t.key].tone : a.stAll} ${active ? a.tileActive : ""}`}
              aria-pressed={active}
              onClick={() => setStatus(t.key)}
            >
              <span className={a.tileTop}>
                <span className={a.tileIcon}>
                  <Icon size={16} />
                </span>
                {t.label}
              </span>
              <span className={a.tileValue}>{t.value ?? "–"}</span>
              <span className={a.tileFoot}>{t.foot}</span>
            </button>
          );
        })}
      </section>

      <section className={a.panel}>
        <div className={a.toolbar}>
          <label className={a.search}>
            <Search size={16} aria-hidden="true" />
            <span className={a.srOnly}>Search sign-ups</span>
            <input
              type="search"
              value={searchText}
              placeholder="Search company, contact, email, GSTIN or city"
              onChange={(e) => setSearchText(e.target.value)}
            />
          </label>
          <fieldset className={a.segment}>
            <legend className={a.srOnly}>Plan</legend>
            {[undefined, ...PLAN_IDS].map((p) => (
              <button
                key={p ?? "all"}
                type="button"
                aria-pressed={plan === p}
                className={plan === p ? a.segOn : undefined}
                onClick={() => setPlan(p)}
              >
                {p ? PLAN[p].label : "All plans"}
                {s && <span className={a.segCount}>{p ? s.plans[p] : s.total}</span>}
              </button>
            ))}
          </fieldset>
        </div>

        <div className={a.tableWrap}>
          <table className={a.table}>
            <thead>
              <tr>
                <th>Company</th>
                <th>Contact</th>
                <th>Plan</th>
                <th>Location</th>
                <th>Books</th>
                <th>Status</th>
                <th className={a.right}>Signed up</th>
              </tr>
            </thead>
            <tbody aria-busy={list.isLoading}>
              {list.isLoading &&
                Array.from({ length: 6 }, (_, i) => (
                  <tr key={i} className={a.skeletonRow}>
                    {Array.from({ length: 7 }, (_, j) => (
                      <td key={j}>
                        <span className={a.skeleton} />
                      </td>
                    ))}
                  </tr>
                ))}
              {list.data?.rows.map((r) => (
                <tr key={r.id} className={a.row} onClick={() => openRow(r)}>
                  <td>
                    <button
                      type="button"
                      className={a.rowOpen}
                      data-signup={r.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        openRow(r);
                      }}
                    >
                      {r.companyName}
                    </button>
                    <span className={a.cellSub}>
                      {r.businessType}
                      {r.gstin && <span className={a.mono}> · {r.gstin}</span>}
                    </span>
                  </td>
                  <td className={a.clip}>
                    {r.contactName}
                    <span className={a.cellSub} title={r.email}>
                      {r.email}
                    </span>
                  </td>
                  <td>
                    <PlanBadge plan={r.plan} />
                  </td>
                  <td>
                    {r.city}
                    <span className={a.cellSub}>{r.state}</span>
                  </td>
                  <td>{r.accountingSoftware}</td>
                  <td>
                    <StatusBadge status={r.status} />
                  </td>
                  <td className={a.right} title={fullDate(r.createdAt)}>
                    {ago(r.createdAt)}
                    <span className={a.cellSub}>{shortDate(r.createdAt)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {list.isError && (
            <div className={a.empty}>
              <p>Couldn't load sign-ups.</p>
              <small>{list.error.message}</small>
            </div>
          )}
          {list.data && total === 0 && (
            <div className={a.empty}>
              <Inbox size={28} />
              <p>{filtered ? "No sign-ups match these filters." : "No sign-ups yet."}</p>
              <small>
                {filtered
                  ? "Try a different status, plan or search."
                  : "When a company signs up on the landing page, it shows up here."}
              </small>
            </div>
          )}
        </div>

        {total > 0 && (
          <footer className={a.pager}>
            <span>
              Showing {from}–{to} of {total}
            </span>
            <span className={a.pagerBtns}>
              <button
                type="button"
                className={a.iconBtn}
                aria-label="Previous page"
                disabled={page === 1}
                onClick={() => setPage((p) => p - 1)}
              >
                <ChevronLeft size={16} />
              </button>
              <button
                type="button"
                className={a.iconBtn}
                aria-label="Next page"
                disabled={to >= total}
                onClick={() => setPage((p) => p + 1)}
              >
                <ChevronRight size={16} />
              </button>
            </span>
          </footer>
        )}
      </section>

      <SignupDrawer
        row={selected}
        onClose={() => setSelected(null)}
        onChange={setSelected}
        onCloseAutoFocus={(e) => {
          // Radix only returns focus to a <Dialog.Trigger>; this drawer has none.
          e.preventDefault();
          if (opener.current?.isConnected) opener.current.focus();
        }}
      />
    </div>
  );
}

/* ───────── approval ───────── */

type Delivery = { url: string; expiresAt: Date; emailed: boolean; emailProblem: string | null };

/** Not approved yet: one button, with a confirm step since it emails them. */
function ApproveBox({ row, onChange }: { row: Row; onChange: (row: Row) => void }) {
  const utils = trpc.useUtils();
  const [confirming, setConfirming] = useState(false);
  const approve = trpc.admin.signups.approve.useMutation();

  const run = () =>
    approve.mutate(
      { id: row.id },
      {
        onSuccess: async (d: Delivery) => {
          onChange({
            ...row,
            status: "approved",
            statusChangedAt: new Date(),
            statusChangedByName: "you",
            inviteStatus: "pending",
            inviteExpiresAt: d.expiresAt,
            inviteEmailedAt: d.emailed ? new Date() : null,
          });
          if (d.emailed) toast.success(`Approved. ${row.email} has their set-password link.`);
          else
            toast.warning(`Approved, but the email didn't go out. Copy the link and send it.`, {
              description: d.emailProblem ?? undefined,
            });
          await Promise.all([
            utils.admin.signups.list.invalidate(),
            utils.admin.signups.summary.invalidate(),
          ]);
        },
        onError: (err) => toast.error(err.message || "Couldn't approve."),
      },
    );

  return (
    <div className={a.approveBox}>
      {confirming ? (
        <>
          <p className={a.approveText}>
            This creates <b>{row.companyName}</b>’s FinAI account and emails <b>{row.email}</b> a
            link to set their password.
          </p>
          <div className={a.approveBtns}>
            <button
              type="button"
              className={a.btnPrimary}
              onClick={run}
              disabled={approve.isPending}
            >
              <Send size={15} /> {approve.isPending ? "Approving…" : "Approve and email"}
            </button>
            <button
              type="button"
              className={a.btnGhost}
              onClick={() => setConfirming(false)}
              disabled={approve.isPending}
            >
              Cancel
            </button>
          </div>
        </>
      ) : (
        <>
          <p className={a.approveText}>
            Approving creates their account and emails them a link to sign in.
          </p>
          <button type="button" className={a.btnPrimary} onClick={() => setConfirming(true)}>
            <UserCheck size={15} /> Approve and send invite
          </button>
        </>
      )}
    </div>
  );
}

/** Approved: where their account stands, and the link to resend or copy. */
function ApprovedState({ row, onChange }: { row: Row; onChange: (row: Row) => void }) {
  const resend = trpc.admin.signups.resendEmail.useMutation();
  const link = trpc.admin.signups.inviteLink.useMutation();
  const [copied, setCopied] = useState(false);
  const [shownLink, setShownLink] = useState<string | null>(null);
  const first = row.contactName.split(/\s+/)[0];

  if (row.inviteStatus === "accepted") {
    return (
      <p className={`${a.stateLine} ${a.stateOk}`}>
        <BadgeCheck size={16} /> Account active: {first} has set a password and signed in.
      </p>
    );
  }

  const expired = row.inviteExpiresAt
    ? new Date(row.inviteExpiresAt).getTime() < Date.now()
    : false;

  const copyLink = () =>
    link.mutate(
      { id: row.id },
      {
        onSuccess: async (d) => {
          if (d.expired) toast.warning("That link has expired. Use “Resend email” for a new one.");
          try {
            await navigator.clipboard.writeText(d.url);
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
          } catch {
            // The browser refused the clipboard: show the link to copy by hand.
            setShownLink(d.url);
          }
        },
        onError: (err) => toast.error(err.message || "Couldn't get the link."),
      },
    );

  const sendAgain = () =>
    resend.mutate(
      { id: row.id },
      {
        onSuccess: (d: Delivery) => {
          onChange({
            ...row,
            inviteExpiresAt: d.expiresAt,
            inviteEmailedAt: d.emailed ? new Date() : row.inviteEmailedAt,
          });
          if (d.emailed) toast.success(`Emailed ${row.email} again.`);
          else
            toast.warning("The email didn't go out. Copy the link and send it.", {
              description: d.emailProblem ?? undefined,
            });
        },
        onError: (err) => toast.error(err.message || "Couldn't resend."),
      },
    );

  return (
    <div className={a.approveBox}>
      <p className={a.stateLine}>
        <BadgeCheck size={16} className={a.okIcon} /> Approved. Waiting for {first} to set a
        password.
      </p>
      {row.inviteEmailedAt ? (
        <p className={a.stateLine}>
          <MailCheck size={16} /> Emailed {ago(row.inviteEmailedAt)} to {row.email}
        </p>
      ) : (
        <p className={`${a.stateLine} ${a.stateWarn}`}>
          <TriangleAlert size={16} /> Not emailed yet. Copy the link and send it to {first}.
        </p>
      )}
      {row.inviteExpiresAt && (
        <p className={`${a.stateLine} ${expired ? a.stateWarn : ""}`}>
          <Link2 size={16} />
          {expired
            ? "The link has expired. Resending makes a new one."
            : `Link works until ${fullDate(new Date(row.inviteExpiresAt))}`}
        </p>
      )}
      <div className={a.approveBtns}>
        <button
          type="button"
          className={a.btnPrimary}
          onClick={sendAgain}
          disabled={resend.isPending}
        >
          <Send size={15} /> {resend.isPending ? "Sending…" : "Resend email"}
        </button>
        <button type="button" className={a.btnGhost} onClick={copyLink} disabled={link.isPending}>
          {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? "Copied" : "Copy link"}
        </button>
      </div>
      {shownLink && (
        <input
          className={a.linkBox}
          readOnly
          value={shownLink}
          aria-label="Set-password link"
          onFocus={(e) => e.currentTarget.select()}
          // biome-ignore lint/a11y/noAutofocus: shown on request, so they can copy it at once
          autoFocus
        />
      )}
    </div>
  );
}

/* ───────── details drawer ───────── */

function SignupDrawer({
  row,
  onClose,
  onChange,
  onCloseAutoFocus,
}: {
  row: Row | null;
  onClose: () => void;
  onChange: (row: Row) => void;
  onCloseAutoFocus: (e: Event) => void;
}) {
  const utils = trpc.useUtils();
  const setStatus = trpc.admin.signups.setStatus.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.admin.signups.list.invalidate(),
        utils.admin.signups.summary.invalidate(),
      ]);
    },
  });
  const [copied, setCopied] = useState<string | null>(null);

  const copy = async (label: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(label);
    setTimeout(() => setCopied((c) => (c === label ? null : c)), 1500);
  };

  const changeStatus = (status: ManualStatus) => {
    if (!row || status === row.status) return;
    setStatus.mutate(
      { id: row.id, status },
      {
        onSuccess: () => {
          onChange({ ...row, status, statusChangedAt: new Date(), statusChangedByName: "you" });
          toast.success(`${STATUS[status].verb}: ${row.companyName}`);
        },
        onError: (err) => toast.error(err.message || "Couldn't change the status."),
      },
    );
  };

  const fields = (rows: [string, ReactNode][]) => (
    <dl className={a.dl}>
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v || <span className={a.none}>Not given</span>}</dd>
        </div>
      ))}
    </dl>
  );

  return (
    <Dialog.Root
      open={row !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {/* Rendered in place, not portalled, so it keeps the portal's colours and fonts. */}
      <Dialog.Overlay className={a.overlay} />
      <Dialog.Content className={a.drawer} onCloseAutoFocus={onCloseAutoFocus}>
        {row && (
          <>
            <div className={a.drawerHead}>
              <div className={a.drawerTitle}>
                <PlanBadge plan={row.plan} />
                <Dialog.Title className={a.h2}>{row.companyName}</Dialog.Title>
                <Dialog.Description className={a.sub}>
                  Signed up {fullDate(row.createdAt)}
                </Dialog.Description>
              </div>
              <Dialog.Close className={a.iconBtn} aria-label="Close">
                <X size={18} />
              </Dialog.Close>
            </div>

            <div className={a.drawerBody}>
              <section className={a.block}>
                <h3 className={a.blockTitle}>Status</h3>
                {row.status === "approved" ? (
                  <ApprovedState row={row} onChange={onChange} />
                ) : (
                  <ApproveBox key={row.id} row={row} onChange={onChange} />
                )}
                <div className={a.statusPick} hidden={row.status === "approved"}>
                  {MANUAL_STATUSES.map((k) => {
                    const st = STATUS[k];
                    const Icon = st.icon;
                    const on = row.status === k;
                    return (
                      <button
                        key={k}
                        type="button"
                        className={`${a.statusOpt} ${st.tone} ${on ? a.statusOn : ""}`}
                        aria-pressed={on}
                        disabled={setStatus.isPending}
                        onClick={() => changeStatus(k)}
                      >
                        <Icon size={15} />
                        {st.label}
                      </button>
                    );
                  })}
                </div>
                {row.statusChangedAt && (
                  <p className={a.statusNote}>
                    Last changed {ago(row.statusChangedAt)}
                    {row.statusChangedByName && ` by ${row.statusChangedByName}`}
                  </p>
                )}
              </section>

              <div className={a.actions}>
                <a className={a.action} href={`mailto:${row.email}`}>
                  <Mail size={16} /> Email
                </a>
                <a
                  className={a.action}
                  href={`https://wa.me/${row.phone.replace(/\D/g, "")}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <MessageCircle size={16} /> WhatsApp
                </a>
                <a className={a.action} href={`tel:${row.phone}`}>
                  <Phone size={16} /> Call
                </a>
              </div>

              <section className={a.block}>
                <h3 className={a.blockTitle}>Company</h3>
                {fields([
                  ["Business type", row.businessType],
                  ["Industry", row.industry],
                  [
                    "GSTIN",
                    row.gstin && (
                      <span className={a.copyRow}>
                        <span className={a.mono}>{row.gstin}</span>
                        <button
                          type="button"
                          className={a.copyBtn}
                          aria-label="Copy GSTIN"
                          onClick={() => copy("gstin", row.gstin ?? "")}
                        >
                          {copied === "gstin" ? <Check size={13} /> : <Copy size={13} />}
                        </button>
                      </span>
                    ),
                  ],
                  ["PAN", row.pan && <span className={a.mono}>{row.pan}</span>],
                  ["Annual turnover", row.turnover],
                ])}
              </section>

              <section className={a.block}>
                <h3 className={a.blockTitle}>Contact</h3>
                {fields([
                  ["Name", row.contactName],
                  ["Role", row.contactRole],
                  ["Email", row.email],
                  ["WhatsApp", row.phone],
                ])}
              </section>

              <section className={a.block}>
                <h3 className={a.blockTitle}>Address</h3>
                <p className={a.address}>
                  {row.address}
                  <br />
                  {row.city}, {row.state} {row.pincode}
                </p>
              </section>

              <section className={a.block}>
                <h3 className={a.blockTitle}>How they work today</h3>
                {fields([
                  ["Accounting software", row.accountingSoftware],
                  ["People who'll use FinAI", row.teamSize],
                  ["Invoices per month", row.invoicesPerMonth],
                ])}
              </section>

              <section className={a.block}>
                <h3 className={a.blockTitle}>Record</h3>
                {fields([
                  ["Consent given", fullDate(row.consentAt)],
                  [
                    "Sign-up ID",
                    <span key="id" className={a.mono}>
                      {row.id}
                    </span>,
                  ],
                ])}
              </section>
            </div>
          </>
        )}
      </Dialog.Content>
    </Dialog.Root>
  );
}
