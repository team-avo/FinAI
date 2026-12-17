/**
 * The portal's Bank page: the business's bank and card accounts as Zoho Books
 * last reported them, the profit and loss worked out from the bank
 * transactions, the statements people sent FinAI on WhatsApp, and how FinAI
 * sorted each statement line. Everything here reads FinAI's copy of the bank
 * data; `syncBank` brings that copy up to date from Zoho.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  type BankBalance,
  bankCategoryRules,
  bankLineCategories,
  bankStatementUploads,
} from "@/lib/db/schema";
import { booksConnection } from "@/lib/zoho/books-connection";
import { KINDS } from "./categorise";
import { type BankPeriod, indiaDate, resolvePeriod } from "./periods";
import { type BankPnL, getBankPnL } from "./pnl";
import { BANK_DATA_MAX_AGE_MS, ensureBankData, getBankSyncState } from "./sync";

/** The periods the page offers. */
export const BANK_PAGE_PERIODS = ["this_month", "last_month", "this_year"] as const;
export type BankPagePeriod = (typeof BANK_PAGE_PERIODS)[number];

export interface BankStatementRow {
  id: string;
  fileName: string;
  dateFrom: string;
  dateTo: string;
  accountLast4: string | null;
  /** The Zoho account it went into, once chosen. */
  account: string | null;
  /** ready (waiting for an account) → importing → imported. */
  status: string;
  lines: number;
  imported: number | null;
  skipped: number | null;
  /** ok: the running balances add up; none: the statement prints none. */
  balanceCheck: string;
  sentAt: string;
}

export interface BankLineRow {
  id: string;
  date: string;
  amount: number;
  direction: "in" | "out";
  counterparty: string;
  /** What kind of payment FinAI took it for, in words. */
  kind: string;
  /** The Zoho account it's filed under, when the kind needs one. */
  category: string | null;
  /** rule, ai, guess or user. */
  source: string;
  /** suggested, recording, recorded, failed or left. */
  status: string;
  error: string | null;
}

export interface BankRuleRow {
  counterparty: string;
  direction: "in" | "out";
  kind: string;
  category: string | null;
}

export interface BankOverview {
  /** Zoho Books is connected, so the bank data can be brought up to date. */
  connected: boolean;
  /** FinAI's copy is old (or misses part of the period): the page should sync it. */
  needsSync: boolean;
  lastSyncedAt: string | null;
  accounts: BankBalance[];
  /** The account the figures are for; null for all of them. */
  accountId: string | null;
  period: { key: BankPagePeriod; label: string; previousLabel: string | null };
  pnl: BankPnL;
  previous: Pick<BankPnL, "moneyIn" | "moneyOut" | "net"> | null;
  statements: BankStatementRow[];
  lines: BankLineRow[];
  lineCounts: Record<string, number>;
  rules: BankRuleRow[];
}

/** "Client payment", "Expense"… for a categorisation kind. */
export function kindLabel(kind: string): string {
  const k = KINDS[kind as keyof typeof KINDS] as { label?: string } | undefined;
  // Drop the note in brackets: "Payment from a client (to match …)" → "Payment from a client".
  if (k?.label) return k.label.replace(/\s*\(.*\)$/, "");
  if (kind === "unknown") return "Not sure yet";
  const words = kind.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function earliestDate(period: BankPagePeriod, today: string): string {
  const p = resolvePeriod(period as BankPeriod, today);
  return p.previous?.range.from ?? p.range.from;
}

export async function bankOverview(
  userId: string | null | undefined,
  orgId: string,
  period: BankPagePeriod,
  accountId?: string | null,
  now: Date = new Date(),
): Promise<BankOverview> {
  const today = indiaDate(now);
  const resolved = resolvePeriod(period as BankPeriod, today);
  const [conn, state] = await Promise.all([
    booksConnection(userId, orgId),
    getBankSyncState(orgId),
  ]);
  const accounts = state?.balances ?? [];
  const account = accountId && accounts.some((a) => a.accountId === accountId) ? accountId : null;

  const [pnl, previous, statements, lines, counts, rules] = await Promise.all([
    getBankPnL(orgId, resolved.range, account ?? undefined),
    resolved.previous
      ? getBankPnL(orgId, resolved.previous.range, account ?? undefined)
      : Promise.resolve(null),
    db
      .select({
        id: bankStatementUploads.id,
        fileName: bankStatementUploads.fileName,
        dateFrom: bankStatementUploads.dateFrom,
        dateTo: bankStatementUploads.dateTo,
        accountLast4: bankStatementUploads.accountLast4,
        account: bankStatementUploads.zohoAccountName,
        status: bankStatementUploads.status,
        lines: sql<number>`jsonb_array_length(${bankStatementUploads.lines})`,
        imported: bankStatementUploads.importedCount,
        skipped: bankStatementUploads.skippedCount,
        balanceCheck: bankStatementUploads.balanceCheck,
        sentAt: bankStatementUploads.createdAt,
      })
      .from(bankStatementUploads)
      .where(eq(bankStatementUploads.orgId, orgId))
      .orderBy(desc(bankStatementUploads.createdAt))
      .limit(30),
    db
      .select()
      .from(bankLineCategories)
      .where(
        and(
          eq(bankLineCategories.orgId, orgId),
          account ? eq(bankLineCategories.zohoAccountId, account) : undefined,
        ),
      )
      .orderBy(desc(bankLineCategories.date), desc(bankLineCategories.createdAt))
      .limit(200),
    db
      .select({ status: bankLineCategories.status, n: sql<number>`count(*)::int` })
      .from(bankLineCategories)
      .where(
        and(
          eq(bankLineCategories.orgId, orgId),
          account ? eq(bankLineCategories.zohoAccountId, account) : undefined,
        ),
      )
      .groupBy(bankLineCategories.status),
    db
      .select()
      .from(bankCategoryRules)
      .where(eq(bankCategoryRules.orgId, orgId))
      .orderBy(desc(bankCategoryRules.updatedAt))
      .limit(60),
  ]);

  const age = state ? now.getTime() - state.lastSyncedAt.getTime() : Number.POSITIVE_INFINITY;
  const needsSync =
    Boolean(conn) &&
    (age > BANK_DATA_MAX_AGE_MS || !state || earliestDate(period, today) < state.syncedFrom);

  return {
    connected: Boolean(conn),
    needsSync,
    lastSyncedAt: state?.lastSyncedAt.toISOString() ?? null,
    accounts,
    accountId: account,
    period: {
      key: period,
      label: resolved.label,
      previousLabel: resolved.previous?.label ?? null,
    },
    pnl,
    previous: previous
      ? { moneyIn: previous.moneyIn, moneyOut: previous.moneyOut, net: previous.net }
      : null,
    statements: statements.map((s) => ({
      ...s,
      lines: Number(s.lines) || 0,
      sentAt: s.sentAt.toISOString(),
    })),
    lines: lines.map((l) => ({
      id: l.id,
      date: l.date,
      amount: Number(l.amount),
      direction: l.direction,
      counterparty: l.counterparty,
      kind: kindLabel(l.kind),
      category: l.categoryName,
      source: l.source,
      status: l.status,
      error: l.error,
    })),
    lineCounts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
    rules: rules.map((r) => ({
      counterparty: r.counterparty,
      direction: r.direction,
      kind: kindLabel(r.kind),
      category: r.categoryName,
    })),
  };
}

/** Bring FinAI's copy of the bank transactions up to date from Zoho for the period. */
export async function syncBank(
  userId: string | null | undefined,
  orgId: string,
  period: BankPagePeriod,
  now: Date = new Date(),
): Promise<{ lastSyncedAt: string | null }> {
  const conn = await booksConnection(userId, orgId);
  if (!conn) return { lastSyncedAt: null };
  const state = await ensureBankData(orgId, conn, earliestDate(period, indiaDate(now)), now);
  return { lastSyncedAt: state?.lastSyncedAt.toISOString() ?? null };
}
