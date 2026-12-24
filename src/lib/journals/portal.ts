/**
 * Manual journal entries for the portal's Journals page: the ones in the
 * business's books (Zoho Books when connected, else pency.ai's own ledger), which
 * of them pency.ai posted, the ones still waiting for a YES, and the balances of
 * the accounts pency.ai's journals move (an Uber wallet, a loan from a director).
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { zohoBooks } from "@/lib/books";
import { db } from "@/lib/db/client";
import { approvalQueue, chartOfAccounts, journalEntries, journalLines } from "@/lib/db/schema";
import { isZohoNotFound } from "@/lib/zoho/books-connection";
import { zohoFetch, zohoFetchAll } from "@/lib/zoho/client";
import {
  type AccountGroup,
  type LedgerAccount,
  naturalBalance,
  normaliseName,
  showsBalance,
} from "./accounts";
import { JOURNAL_YES_WINDOW_MS, journalPayload } from "./drafts";
import { finaiLedger, ledgerForOrg, zohoLedger } from "./ledger";

export interface JournalRow {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  number: string | null;
  reference: string | null;
  narration: string;
  total: number;
  /** Zoho's status (published, draft); null for pency.ai's own ledger. */
  status: string | null;
  /** Posted by pency.ai after someone said yes. */
  byFinai: boolean;
}

export interface PendingJournal {
  approvalId: string;
  createdAt: string;
  date: string;
  narration: string;
  reference: string | null;
  postsTo: "Zoho Books" | "pency.ai";
  lines: { account: string; debit: number; credit: number; newAccount: boolean }[];
  total: number;
  /** Still inside the 24 hours in which a YES on WhatsApp posts it. */
  answerableOnWhatsApp: boolean;
}

export interface JournalsOverview {
  source: "zoho" | "db";
  journals: JournalRow[];
  pending: PendingJournal[];
}

export interface JournalLineView {
  account: string;
  debit: number;
  credit: number;
  description: string | null;
}

export interface AccountBalance {
  account: string;
  group: AccountGroup;
  /** In the account's natural direction: what's left in a wallet, what's owed on a loan. */
  balance: number;
}

interface ZohoJournalListItem {
  journal_id: string;
  journal_date?: string;
  entry_number?: string;
  reference_number?: string;
  notes?: string;
  total?: number | string;
  status?: string;
}

interface ZohoJournalDetail {
  line_items?: {
    account_name?: string;
    debit_or_credit?: "debit" | "credit";
    amount?: number | string;
    description?: string;
  }[];
}

const num = (v: unknown): number => {
  const n = typeof v === "string" ? Number(v.replace(/,/g, "")) : Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;

type ApprovalRow = typeof approvalQueue.$inferSelect;

/** pency.ai's journal approvals: the ones waiting, and the ones it posted. */
async function journalApprovals(orgId: string): Promise<ApprovalRow[]> {
  return db
    .select()
    .from(approvalQueue)
    .where(
      and(
        eq(approvalQueue.orgId, orgId),
        eq(approvalQueue.type, "journal_entry"),
        inArray(approvalQueue.status, ["pending", "approved"]),
      ),
    )
    .orderBy(desc(approvalQueue.createdAt))
    .limit(300);
}

/** The id of the journal an approval posted, if it posted one. */
export function postedJournalId(payload: unknown): string | null {
  const posted = (payload as { posted?: { id?: unknown } } | null)?.posted;
  return typeof posted?.id === "string" && posted.id ? posted.id : null;
}

/** A journal waiting for a YES, as the page shows it. Null if the payload isn't one. */
export function toPendingJournal(row: ApprovalRow, now = Date.now()): PendingJournal | null {
  const parsed = journalPayload.safeParse(row.payload);
  if (!parsed.success) return null;
  const p = parsed.data;
  return {
    approvalId: row.id,
    createdAt: row.createdAt.toISOString(),
    date: p.date,
    narration: p.narration,
    reference: p.reference ?? null,
    postsTo: p.ledger === "zoho" ? "Zoho Books" : "pency.ai",
    lines: p.lines.map((l) => ({
      account: l.accountName,
      debit: l.debit,
      credit: l.credit,
      newAccount: !l.accountId,
    })),
    total: round2(p.lines.reduce((s, l) => s + l.debit, 0)),
    answerableOnWhatsApp:
      Boolean(p.requestedBy) && now - row.createdAt.getTime() < JOURNAL_YES_WINDOW_MS,
  };
}

export async function listJournals(
  userId: string | null | undefined,
  orgId: string,
): Promise<JournalsOverview> {
  const [conn, approvals] = await Promise.all([zohoBooks(userId, orgId), journalApprovals(orgId)]);
  const postedIds = new Set(approvals.map((a) => postedJournalId(a.payload)).filter(Boolean));
  const pending = approvals
    .filter((a) => a.status === "pending")
    .map((a) => toPendingJournal(a))
    .filter((p): p is PendingJournal => p !== null);

  if (conn) {
    const rows = await zohoFetchAll<ZohoJournalListItem>(
      conn,
      "/journals",
      "journals",
      { query: { sort_column: "journal_date", sort_order: "D" } },
      2,
      200,
    );
    return {
      source: "zoho",
      pending,
      journals: rows.map((j) => ({
        id: j.journal_id,
        date: j.journal_date ?? "",
        number: j.entry_number || null,
        reference: j.reference_number || null,
        narration: j.notes?.trim() || "",
        total: num(j.total),
        status: j.status ?? null,
        byFinai: postedIds.has(j.journal_id),
      })),
    };
  }

  const entries = await db
    .select({
      id: journalEntries.id,
      date: journalEntries.date,
      narration: journalEntries.narration,
      total: sql<string>`coalesce(sum(${journalLines.debit}), 0)`,
    })
    .from(journalEntries)
    .leftJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
    .where(and(eq(journalEntries.orgId, orgId), eq(journalEntries.sourceType, "manual")))
    .groupBy(journalEntries.id)
    .orderBy(desc(journalEntries.date))
    .limit(400);
  return {
    source: "db",
    pending,
    journals: entries.map((e) => ({
      id: e.id,
      date: e.date.toISOString().slice(0, 10),
      number: null,
      reference: null,
      narration: e.narration,
      total: num(e.total),
      status: null,
      byFinai: postedIds.has(e.id),
    })),
  };
}

/** One journal's debit and credit lines, or null if the books have no such journal. */
export async function journalLinesFor(
  userId: string | null | undefined,
  orgId: string,
  id: string,
): Promise<JournalLineView[] | null> {
  const conn = await zohoBooks(userId, orgId);
  if (conn) {
    if (!/^\d+$/.test(id)) return null;
    try {
      const data = await zohoFetch<{ journal?: ZohoJournalDetail }>(conn, `/journals/${id}`);
      return (data.journal?.line_items ?? []).map((l) => {
        const amount = num(l.amount);
        return {
          account: l.account_name ?? "Account",
          debit: l.debit_or_credit === "debit" ? amount : 0,
          credit: l.debit_or_credit === "credit" ? amount : 0,
          description: l.description?.trim() || null,
        };
      });
    } catch (err) {
      if (isZohoNotFound(err)) return null;
      throw err;
    }
  }

  const [entry] = await db
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(and(eq(journalEntries.id, id), eq(journalEntries.orgId, orgId)))
    .limit(1);
  if (!entry) return null;
  const rows = await db
    .select({
      account: chartOfAccounts.name,
      debit: journalLines.debit,
      credit: journalLines.credit,
      description: journalLines.narration,
    })
    .from(journalLines)
    .leftJoin(chartOfAccounts, eq(chartOfAccounts.id, journalLines.accountId))
    .where(eq(journalLines.entryId, id));
  return rows.map((r) => ({
    account: r.account ?? "Account",
    debit: num(r.debit),
    credit: num(r.credit),
    description: r.description,
  }));
}

/**
 * The accounts pency.ai's posted journals moved whose balance means something on
 * its own (a wallet, an advance, a loan), newest first. Bank and cash accounts
 * are left out: the bank feed already shows those.
 */
export function balanceAccounts(
  approvals: Pick<ApprovalRow, "status" | "payload">[],
  limit = 8,
): { id: string | null; name: string; group: AccountGroup }[] {
  const seen = new Set<string>();
  const out: { id: string | null; name: string; group: AccountGroup }[] = [];
  for (const a of approvals) {
    if (a.status !== "approved" || !postedJournalId(a.payload)) continue;
    const parsed = journalPayload.safeParse(a.payload);
    if (!parsed.success) continue;
    for (const l of parsed.data.lines) {
      if (!showsBalance(l.group) || l.isCashOrBank) continue;
      const key = normaliseName(l.accountName);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ id: l.accountId, name: l.accountName, group: l.group });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export async function journalBalances(
  userId: string | null | undefined,
  orgId: string,
): Promise<AccountBalance[]> {
  const [conn, approvals] = await Promise.all([zohoBooks(userId, orgId), journalApprovals(orgId)]);
  const wanted = balanceAccounts(approvals);
  if (!wanted.length) return [];
  const ledger = conn ? zohoLedger(conn) : finaiLedger(orgId);

  // An account pency.ai opened when it posted has no id in the draft: find it by name.
  let chart: LedgerAccount[] | null = null;
  if (wanted.some((w) => !w.id)) {
    chart = await ledger.listAccounts().catch(() => null);
  }
  const resolved = wanted
    .map((w) => {
      if (w.id) return { id: w.id, name: w.name, group: w.group };
      const found = chart?.find((a) => normaliseName(a.name) === normaliseName(w.name));
      return found ? { id: found.id, name: found.name, group: w.group } : null;
    })
    .filter((w): w is { id: string; name: string; group: AccountGroup } => w !== null);

  const results = await Promise.allSettled(
    resolved.map(async (a) => ({
      account: a.name,
      group: a.group,
      balance: naturalBalance(
        a.group,
        await ledger.debitMinusCredit({ id: a.id, name: a.name, group: a.group }),
      ),
    })),
  );
  return results
    .filter((r): r is PromiseFulfilledResult<AccountBalance> => r.status === "fulfilled")
    .map((r) => r.value);
}

// ─── The New journal form ────────────────────────────────────────────────────

export interface JournalAccountOption {
  name: string;
  code: string | null;
  group: AccountGroup;
  isCashOrBank: boolean;
}

const GROUP_ORDER: AccountGroup[] = ["asset", "liability", "equity", "income", "expense"];

/** The chart of accounts for the picker: assets first, then A to Z in each group. */
export function sortAccounts(accounts: LedgerAccount[]): JournalAccountOption[] {
  return accounts
    .map((a) => ({
      name: a.name,
      code: a.code ?? null,
      group: a.group,
      isCashOrBank: Boolean(a.isCashOrBank),
    }))
    .sort(
      (x, y) =>
        GROUP_ORDER.indexOf(x.group) - GROUP_ORDER.indexOf(y.group) ||
        x.name.localeCompare(y.name, "en", { sensitivity: "base" }),
    );
}

/**
 * The accounts a new journal can use, from the same books the draft will be
 * checked and posted against (Zoho Books when connected, else pency.ai's ledger).
 */
export async function journalAccounts(
  userId: string | null,
  orgId: string,
): Promise<{ postsTo: string; accounts: JournalAccountOption[] }> {
  const ledger = await ledgerForOrg(orgId, userId);
  return { postsTo: ledger.label, accounts: sortAccounts(await ledger.listAccounts()) };
}
