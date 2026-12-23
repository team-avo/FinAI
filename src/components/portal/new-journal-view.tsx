"use client";

import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  Loader2,
  Plus,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { type AccountGroup, NEW_ACCOUNT_KINDS, normaliseName } from "@/lib/journals/accounts";
import type { DraftJournalResult, PostedJournal } from "@/lib/journals/drafts";
import {
  type FormLine,
  filledLines,
  formProblems,
  formTotals,
  indiaToday,
  type JournalForm,
  NEW_KIND_LABELS,
  toDraftInput,
} from "@/lib/journals/form";
import type { JournalAccountOption } from "@/lib/journals/portal";
import { trpc } from "@/lib/trpc/client";
import { cn } from "@/lib/utils";
import {
  Card,
  fmtDate,
  inr,
  LoadError,
  Page,
  PageHeader,
  PageSkeleton,
  useSignedOutRedirect,
} from "./ui";

type Drafted = Extract<DraftJournalResult, { status: "drafted" }>;

const retry = (count: number, err: { data?: { code?: string } | null }) =>
  err.data?.code !== "UNAUTHORIZED" && count < 2;

const GROUP_LABEL: Record<AccountGroup, string> = {
  asset: "Assets",
  liability: "Liabilities",
  equity: "Equity",
  income: "Income",
  expense: "Expenses",
};

const MAX_LINES = 20;
const primaryBtn =
  "inline-flex items-center gap-1.5 rounded-lg bg-brand-gradient px-3.5 py-2 text-[12.5px] font-bold text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50";
const secondaryBtn =
  "inline-flex items-center gap-1.5 rounded-lg border border-border bg-bg-elevated px-3.5 py-2 text-[12.5px] font-semibold text-fg hover:border-border-strong disabled:cursor-not-allowed disabled:opacity-50";
const field =
  "h-9 w-full rounded-lg border border-border bg-bg-elevated px-3 text-[13px] text-fg placeholder:text-fg-subtle focus:border-brand/60 disabled:opacity-60";

let lineCount = 0;
export const newLine = (): FormLine => ({
  key: `l${++lineCount}`,
  account: "",
  newKind: null,
  debit: "",
  credit: "",
  description: "",
});
const emptyForm = (): JournalForm => ({
  date: indiaToday(),
  narration: "",
  reference: "",
  lines: [newLine(), newLine()],
});

export function NewJournalView() {
  const utils = trpc.useUtils();
  const accountsQ = trpc.journals.accounts.useQuery(undefined, { staleTime: 5 * 60_000, retry });
  const overview = trpc.home.overview.useQuery(undefined, { staleTime: 60_000, retry: false });
  useSignedOutRedirect(accountsQ.error?.data?.code);
  const readOnly = overview.data?.me.role === "viewer";

  const [form, setForm] = useState<JournalForm>(emptyForm);
  const [problems, setProblems] = useState<string[]>([]);
  const [draft, setDraft] = useState<Drafted | null>(null);
  const [posted, setPosted] = useState<PostedJournal | null>(null);

  const draftM = trpc.journals.draft.useMutation();
  const approveM = trpc.approvals.approve.useMutation();
  const rejectM = trpc.approvals.reject.useMutation();

  const accounts = accountsQ.data?.accounts ?? [];
  const postsTo = accountsQ.data?.postsTo ?? "Zoho Books";
  const known = useMemo(
    () => new Set((accountsQ.data?.accounts ?? []).map((a) => normaliseName(a.name))),
    [accountsQ.data],
  );

  if (accountsQ.error) return <LoadError what="your chart of accounts" />;
  if (!accountsQ.data) return <PageSkeleton label="chart of accounts" />;

  const setLine = (key: string, patch: Partial<FormLine>) =>
    setForm((f) => ({ ...f, lines: f.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) }));

  const review = () => {
    const found = formProblems(form, known);
    setProblems(found);
    if (found.length) return;
    draftM.mutate(toDraftInput(form), {
      onSuccess: (res) => {
        if (res.status === "drafted") {
          setDraft(res);
          window.scrollTo({ top: 0, behavior: "smooth" });
        } else if (res.status === "needs_fix") {
          setProblems(res.problems);
        } else {
          setProblems(
            res.accounts.map(
              (a) =>
                `“${a.asked}” isn’t in your chart of accounts${a.options.length ? `. Did you mean ${a.options.join(" or ")}?` : "."}`,
            ),
          );
        }
      },
      onError: (err) => setProblems([err.message]),
    });
  };

  // Back to the form: the held draft is dropped, and a fresh one is made on review.
  const edit = () => {
    if (draft) rejectM.mutate({ id: draft.approvalId, reason: "Edited before posting" });
    setDraft(null);
    approveM.reset();
  };

  const post = () => {
    if (!draft) return;
    approveM.mutate(
      { id: draft.approvalId },
      {
        onSuccess: (res) => {
          const done = res.posted as PostedJournal | null;
          if (!done) {
            toast.message("That journal was already handled. Check Journals or Approvals.");
            return;
          }
          setPosted(done);
          setDraft(null);
          utils.journals.invalidate();
          utils.approvals.invalidate();
          utils.home.overview.invalidate();
          window.scrollTo({ top: 0, behavior: "smooth" });
        },
      },
    );
  };

  const startAgain = () => {
    setForm(emptyForm());
    setPosted(null);
    setProblems([]);
    approveM.reset();
  };

  return (
    <Page>
      <PageHeader
        eyebrow="Books"
        title="New journal entry"
        description={`Write the entry, check it, then post it to ${postsTo}. Debits must equal credits.`}
        actions={
          <Link href="/journals" className={secondaryBtn}>
            <ArrowLeft className="h-3.5 w-3.5" />
            All journals
          </Link>
        }
      />

      {readOnly && (
        <p className="rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-[13px] text-warning">
          Your access is read-only, so you can look but can’t post journal entries.
        </p>
      )}

      {posted ? (
        <PostedCard posted={posted} onAnother={startAgain} />
      ) : draft ? (
        <ReviewCard
          draft={draft}
          form={form}
          posting={approveM.isPending}
          error={approveM.error?.message ?? null}
          onPost={post}
          onEdit={edit}
          readOnly={readOnly}
        />
      ) : (
        <>
          <Card title="Entry" icon={BookOpen}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[180px_minmax(0,1fr)_200px]">
              <Field label="Date">
                <input
                  type="date"
                  value={form.date}
                  max={indiaToday()}
                  onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))}
                  className={field}
                />
              </Field>
              <Field label="Narration">
                <input
                  value={form.narration}
                  maxLength={300}
                  placeholder="What it’s for, e.g. Uber wallet top-up"
                  onChange={(e) => setForm((f) => ({ ...f, narration: e.target.value }))}
                  className={field}
                />
              </Field>
              <Field label="Reference (optional)">
                <input
                  value={form.reference}
                  maxLength={50}
                  placeholder="e.g. UTR or voucher no."
                  onChange={(e) => setForm((f) => ({ ...f, reference: e.target.value }))}
                  className={field}
                />
              </Field>
            </div>
          </Card>

          <Card title="Lines">
            <LinesEditor
              lines={form.lines}
              accounts={accounts}
              postsTo={postsTo}
              onChange={setLine}
              onAdd={() =>
                setForm((f) =>
                  f.lines.length >= MAX_LINES ? f : { ...f, lines: [...f.lines, newLine()] },
                )
              }
              onRemove={(key) =>
                setForm((f) =>
                  f.lines.length <= 2 ? f : { ...f, lines: f.lines.filter((l) => l.key !== key) },
                )
              }
            />
          </Card>

          {problems.length > 0 && (
            <div
              role="alert"
              className="rounded-xl border border-negative/30 bg-negative/10 px-4 py-3 text-[13px] text-negative"
            >
              <p className="font-semibold">Fix these first:</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={review}
              disabled={draftM.isPending || readOnly}
              className={primaryBtn}
            >
              {draftM.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Review entry
            </button>
            <p className="text-[12.5px] text-fg-muted">
              Nothing is posted yet: you’ll see the entry and the balances it changes first.
            </p>
          </div>
        </>
      )}
    </Page>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the child passed in
    <label className="block">
      <span className="mb-1.5 block text-[12px] font-medium text-fg-muted">{label}</span>
      {children}
    </label>
  );
}

/** The journal's lines: accounts, descriptions, debits and credits, with totals. */
export function LinesEditor({
  lines,
  accounts,
  postsTo,
  onChange,
  onAdd,
  onRemove,
}: {
  lines: FormLine[];
  accounts: JournalAccountOption[];
  postsTo: string;
  onChange: (key: string, patch: Partial<FormLine>) => void;
  onAdd: () => void;
  onRemove: (key: string) => void;
}) {
  const totals = formTotals(lines);
  const started = totals.debit > 0 || totals.credit > 0;
  const grid =
    "grid grid-cols-1 gap-2 md:grid-cols-[minmax(0,2.2fr)_minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_2rem] md:items-start";

  return (
    <div>
      <div
        className={cn(
          grid,
          "hidden pb-2 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle md:grid",
        )}
      >
        <span>Account</span>
        <span>Description (optional)</span>
        <span className="text-right">Debit ₹</span>
        <span className="text-right">Credit ₹</span>
        <span />
      </div>
      <ul className="space-y-3 md:space-y-2">
        {lines.map((l, i) => (
          <li
            key={l.key}
            className={cn(grid, "rounded-xl border border-border p-3 md:border-0 md:p-0")}
          >
            <div className="min-w-0">
              <AccountPicker
                label={`Line ${i + 1} account`}
                value={l.account}
                isNew={l.newKind !== null}
                accounts={accounts}
                onType={(account) => onChange(l.key, { account, newKind: null })}
                onSelect={(account, isNew) =>
                  onChange(l.key, { account, newKind: isNew ? (l.newKind ?? "") : null })
                }
              />
              {l.newKind !== null && (
                <div className="mt-1.5">
                  <select
                    aria-label={`Kind of new account on line ${i + 1}`}
                    value={l.newKind}
                    onChange={(e) =>
                      onChange(l.key, { newKind: e.target.value as FormLine["newKind"] })
                    }
                    className={cn(field, "h-8 text-[12.5px]")}
                  >
                    <option value="">What kind of account is it?</option>
                    {NEW_ACCOUNT_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {NEW_KIND_LABELS[k]}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-[11.5px] text-fg-subtle">
                    Opened in {postsTo} when you post.
                  </p>
                </div>
              )}
            </div>
            <input
              aria-label={`Line ${i + 1} description`}
              value={l.description}
              maxLength={200}
              placeholder="Description"
              onChange={(e) => onChange(l.key, { description: e.target.value })}
              className={field}
            />
            <AmountInput
              label={`Line ${i + 1} debit`}
              value={l.debit}
              onChange={(debit) => onChange(l.key, debit ? { debit, credit: "" } : { debit })}
            />
            <AmountInput
              label={`Line ${i + 1} credit`}
              value={l.credit}
              onChange={(credit) => onChange(l.key, credit ? { credit, debit: "" } : { credit })}
            />
            <button
              type="button"
              aria-label={`Remove line ${i + 1}`}
              onClick={() => onRemove(l.key)}
              disabled={lines.length <= 2}
              className="flex h-9 w-8 items-center justify-center rounded-lg text-fg-subtle hover:bg-bg-subtle hover:text-negative disabled:invisible"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <button
          type="button"
          onClick={onAdd}
          disabled={lines.length >= MAX_LINES}
          className={secondaryBtn}
        >
          <Plus className="h-3.5 w-3.5" />
          Add line
        </button>
        <div className="flex flex-wrap items-center gap-4 text-[13px]">
          <span className="text-fg-muted">
            Debits{" "}
            <span className="font-semibold tabular-nums text-fg">
              {inr(totals.debit, { paise: true })}
            </span>
          </span>
          <span className="text-fg-muted">
            Credits{" "}
            <span className="font-semibold tabular-nums text-fg">
              {inr(totals.credit, { paise: true })}
            </span>
          </span>
          {started &&
            (totals.difference === 0 ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-brand/30 bg-brand/10 px-2 py-0.5 text-[12px] font-semibold text-brand">
                <Check className="h-3.5 w-3.5" />
                Balanced
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-[12px] font-semibold text-warning">
                Out by {inr(Math.abs(totals.difference), { paise: true })}
              </span>
            ))}
        </div>
      </div>
    </div>
  );
}

function AmountInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <input
      aria-label={label}
      inputMode="decimal"
      value={value}
      placeholder="0.00"
      onChange={(e) => onChange(e.target.value)}
      className={cn(field, "text-right tabular-nums")}
    />
  );
}

type Option = { kind: "account"; account: JournalAccountOption } | { kind: "new"; name: string };

/**
 * A searchable list of the chart of accounts. Typing filters it; the last
 * option opens a new account with the typed name when nothing matches exactly.
 */
function AccountPicker({
  label,
  value,
  isNew,
  accounts,
  onType,
  onSelect,
}: {
  label: string;
  value: string;
  isNew: boolean;
  accounts: JournalAccountOption[];
  onType: (text: string) => void;
  onSelect: (account: string, isNew: boolean) => void;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const options = useMemo<Option[]>(() => {
    const q = normaliseName(query);
    const matches = q
      ? accounts.filter(
          (a) =>
            normaliseName(a.name).includes(q) || (a.code ? normaliseName(a.code) === q : false),
        )
      : accounts;
    const out: Option[] = matches.slice(0, 80).map((account) => ({ kind: "account", account }));
    const exact = accounts.some((a) => normaliseName(a.name) === q);
    if (q && !exact) out.push({ kind: "new", name: query.trim() });
    return out;
  }, [accounts, query]);

  const choose = (o: Option) => {
    if (o.kind === "account") onSelect(o.account.name, false);
    else onSelect(o.name, true);
    setOpen(false);
  };

  const move = (to: number) => {
    const next = Math.max(0, Math.min(options.length - 1, to));
    setActive(next);
    listRef.current?.children[next]?.scrollIntoView({ block: "nearest" });
  };

  return (
    <div className="relative">
      <input
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
        value={value}
        placeholder="Search accounts"
        autoComplete="off"
        onFocus={() => {
          setQuery("");
          setActive(0);
          setOpen(true);
        }}
        onChange={(e) => {
          onType(e.target.value);
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
          // A name typed in full counts as picked, spelled as the chart has it.
          const typed = normaliseName(value);
          const match = !isNew && typed && accounts.find((a) => normaliseName(a.name) === typed);
          if (match && match.name !== value) onSelect(match.name, false);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            if (!open) setOpen(true);
            else move(active + 1);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            move(active - 1);
          } else if (e.key === "Enter" && open && options[active]) {
            e.preventDefault();
            choose(options[active]);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
        className={cn(field, isNew && "border-info/50 pr-16")}
      />
      {isNew && (
        <span className="pointer-events-none absolute right-2 top-2 rounded-full bg-info/15 px-1.5 py-0.5 text-[10.5px] font-semibold text-info">
          New
        </span>
      )}
      {open && options.length > 0 && (
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={`${label} options`}
          className="absolute left-0 right-0 top-full z-30 mt-1 max-h-72 overflow-auto rounded-xl border border-border-strong bg-surface p-1 shadow-xl"
        >
          {options.map((o, i) => {
            const groupStart =
              o.kind === "account" &&
              (i === 0 ||
                options[i - 1].kind !== "account" ||
                (options[i - 1] as { account: JournalAccountOption }).account.group !==
                  o.account.group);
            return (
              <div
                key={o.kind === "account" ? `a-${o.account.name}` : "new"}
                id={`${listId}-${i}`}
                role="option"
                tabIndex={-1}
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(o);
                }}
                onMouseEnter={() => setActive(i)}
                className="cursor-pointer"
              >
                {groupStart && o.kind === "account" && (
                  <span className="block px-2 pb-0.5 pt-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-fg-subtle">
                    {GROUP_LABEL[o.account.group]}
                  </span>
                )}
                <span
                  className={cn(
                    "flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[13px]",
                    i === active ? "bg-bg-subtle text-fg" : "text-fg-muted",
                  )}
                >
                  {o.kind === "account" ? (
                    <>
                      <span className="truncate">{o.account.name}</span>
                      {o.account.code && (
                        <span className="shrink-0 font-mono text-[11px] text-fg-subtle">
                          {o.account.code}
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="flex items-center gap-1.5 text-info">
                      <Plus className="h-3.5 w-3.5" />
                      Open a new account “{o.name}”
                    </span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ReviewCard({
  draft,
  form,
  posting,
  error,
  onPost,
  onEdit,
  readOnly,
}: {
  draft: Drafted;
  form: JournalForm;
  posting: boolean;
  error: string | null;
  onPost: () => void;
  onEdit: () => void;
  readOnly: boolean;
}) {
  const lines = filledLines(form.lines);
  return (
    <Card title="Check the entry before posting" icon={BookOpen}>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-[13px] sm:grid-cols-[auto_minmax(0,1fr)]">
        <dt className="text-fg-muted">Date</dt>
        <dd className="text-fg">{fmtDate(draft.date)}</dd>
        <dt className="text-fg-muted">Narration</dt>
        <dd className="text-fg">{draft.narration}</dd>
        {form.reference.trim() && (
          <>
            <dt className="text-fg-muted">Reference</dt>
            <dd className="text-fg">{form.reference.trim()}</dd>
          </>
        )}
        <dt className="text-fg-muted">Posts to</dt>
        <dd className="text-fg">{draft.postsTo}</dd>
      </dl>

      <table className="mt-4 w-full text-[13px]">
        <thead>
          <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-fg-subtle">
            <th className="py-2 font-semibold">Account</th>
            <th className="py-2 text-right font-semibold">Debit</th>
            <th className="py-2 text-right font-semibold">Credit</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.key} className="border-b border-border/60">
              <td className="py-2 pr-3 text-fg">
                {l.account.trim()}
                {l.newKind && (
                  <span className="ml-1.5 rounded-full bg-info/15 px-1.5 py-0.5 text-[10.5px] font-semibold text-info">
                    New
                  </span>
                )}
                {l.description.trim() && (
                  <span className="block text-[11.5px] text-fg-subtle">{l.description.trim()}</span>
                )}
              </td>
              <td className="py-2 text-right tabular-nums text-fg">
                {l.debit.trim() ? `₹${l.debit.trim().replace(/^₹\s*/, "")}` : ""}
              </td>
              <td className="py-2 text-right tabular-nums text-fg">
                {l.credit.trim() ? `₹${l.credit.trim().replace(/^₹\s*/, "")}` : ""}
              </td>
            </tr>
          ))}
          <tr>
            <td className="py-2 font-semibold text-fg">Total</td>
            <td className="py-2 text-right font-semibold tabular-nums text-fg">{draft.total}</td>
            <td className="py-2 text-right font-semibold tabular-nums text-fg">{draft.total}</td>
          </tr>
        </tbody>
      </table>

      {draft.balances.length > 0 && (
        <div className="mt-4">
          <p className="text-[12px] font-medium text-fg-muted">Balances after posting</p>
          <ul className="mt-1.5 space-y-1 text-[13px]">
            {draft.balances.map((b) => (
              <li key={b.account} className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-fg">{b.account}</span>
                <span className="tabular-nums text-fg-muted">
                  {b.before} → <span className="font-semibold text-fg">{b.after}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {draft.newAccounts.length > 0 && (
        <p className="mt-3 text-[12.5px] text-info">
          Posting opens {draft.newAccounts.join(", ")} in {draft.postsTo}.
        </p>
      )}

      {draft.warnings.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {draft.warnings.map((w) => (
            <li key={w} className="flex items-start gap-1.5 text-[12.5px] text-warning">
              <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
              {w}
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p
          role="alert"
          className="mt-4 rounded-xl border border-negative/30 bg-negative/10 px-4 py-3 text-[13px] text-negative"
        >
          {draft.postsTo} didn’t take it, so nothing was posted: {error}
        </p>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onPost}
          disabled={posting || readOnly}
          className={primaryBtn}
        >
          {posting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          Post to {draft.postsTo}
        </button>
        <button type="button" onClick={onEdit} disabled={posting} className={secondaryBtn}>
          Edit entry
        </button>
        <Link
          href="/journals"
          onClick={() => toast.message("Saved. It’s waiting for your OK in Approvals.")}
          className="text-[12.5px] font-medium text-brand hover:underline"
        >
          Post later from Approvals
        </Link>
      </div>
    </Card>
  );
}

function PostedCard({ posted, onAnother }: { posted: PostedJournal; onAnother: () => void }) {
  return (
    <Card>
      <div className="flex items-start gap-3">
        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-brand" />
        <div className="min-w-0">
          <p className="text-[15px] font-semibold text-fg">
            Posted {posted.number ? `journal ${posted.number}` : "the journal"} to {posted.postsTo}
          </p>
          <p className="mt-0.5 text-[13px] text-fg-muted">{posted.narration}</p>
          {posted.balances.length > 0 && (
            <ul className="mt-3 space-y-1 text-[13px]">
              {posted.balances.map((b) => (
                <li key={b.account} className="text-fg-muted">
                  {b.account} now has{" "}
                  <span className="font-semibold tabular-nums text-fg">
                    {inr(b.balance, { paise: true })}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-4 flex flex-wrap gap-3">
            <Link href="/journals" className={secondaryBtn}>
              See all journals
            </Link>
            <button type="button" onClick={onAnother} className={primaryBtn}>
              <Plus className="h-3.5 w-3.5" />
              New journal
            </button>
          </div>
        </div>
      </div>
    </Card>
  );
}
