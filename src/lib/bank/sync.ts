import { and, eq, gte, lte, notInArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  type BankBalance,
  bankSyncState,
  bankTransactions,
  type NewBankTransaction,
  type ZohoConnection,
} from "@/lib/db/schema";
import {
  listZohoBankTransactions,
  listZohoStatementAccounts,
  toBankBalance,
  toBankTransactionRow,
} from "@/lib/zoho/bank";
import { addDays, type DateRange, financialYearStart, indiaDate } from "./periods";

/**
 * Copies an org's bank transactions out of Zoho Books into FinAI. Runs every
 * morning (see /api/cron/bank-sync) and again when someone asks for a report on
 * data older than a few hours.
 *
 * For the dates it covers, FinAI ends up with exactly what Zoho has: new
 * transactions are added, ones the client re-categorised in Zoho are updated,
 * and ones Zoho no longer has (deleted, or merged when matched) are removed. So
 * running it twice never counts anything twice.
 */

/** Re-read data older than this before answering a report. */
export const BANK_DATA_MAX_AGE_MS = 6 * 60 * 60 * 1000;

export type BankSyncState = typeof bankSyncState.$inferSelect;

export interface BankSyncResult {
  range: DateRange;
  accounts: number;
  saved: number;
  removed: number;
}

/**
 * The dates the daily sync re-reads: this financial year, and at least the
 * whole of last month, so month-on-month comparisons work in April too.
 * Categories the client changes in Zoho later in the year are picked up.
 */
export function dailySyncRange(today: string): DateRange {
  const fyStart = financialYearStart(today);
  const lastMonthStart = `${addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-01`;
  return { from: fyStart < lastMonthStart ? fyStart : lastMonthStart, to: today };
}

export async function getBankSyncState(orgId: string): Promise<BankSyncState | null> {
  const [row] = await db
    .select()
    .from(bankSyncState)
    .where(eq(bankSyncState.orgId, orgId))
    .limit(1);
  return row ?? null;
}

export async function syncBankTransactions(
  orgId: string,
  conn: ZohoConnection,
  range: DateRange,
  now: Date = new Date(),
): Promise<BankSyncResult> {
  const accounts = await listZohoStatementAccounts(conn);

  const rows: NewBankTransaction[] = [];
  for (const account of accounts) {
    const lines = await listZohoBankTransactions(conn, account.account_id, range);
    for (const line of lines) {
      const row = toBankTransactionRow(orgId, account, line);
      if (row) rows.push(row);
    }
  }
  // A transaction can appear under two of the org's accounts (a transfer); keep one.
  const unique = [...new Map(rows.map((r) => [r.zohoTransactionId, r])).values()];
  const ids = unique.map((r) => r.zohoTransactionId);
  const balances: BankBalance[] = accounts.map(toBankBalance);

  const today = indiaDate(now);
  const previous = await getBankSyncState(orgId);

  const removed = await db.transaction(async (tx) => {
    const inRange = and(
      eq(bankTransactions.orgId, orgId),
      gte(bankTransactions.date, range.from),
      lte(bankTransactions.date, range.to),
    );
    const gone = await tx
      .delete(bankTransactions)
      .where(
        ids.length ? and(inRange, notInArray(bankTransactions.zohoTransactionId, ids)) : inRange,
      )
      .returning({ id: bankTransactions.id });

    for (let i = 0; i < unique.length; i += 500) {
      await tx
        .insert(bankTransactions)
        .values(unique.slice(i, i + 500))
        .onConflictDoUpdate({
          target: [bankTransactions.orgId, bankTransactions.zohoTransactionId],
          set: {
            zohoAccountId: sql`excluded.zoho_account_id`,
            accountName: sql`excluded.account_name`,
            date: sql`excluded.date`,
            amount: sql`excluded.amount`,
            direction: sql`excluded.direction`,
            zohoStatus: sql`excluded.zoho_status`,
            transactionType: sql`excluded.transaction_type`,
            category: sql`excluded.category`,
            payee: sql`excluded.payee`,
            description: sql`excluded.description`,
            referenceNumber: sql`excluded.reference_number`,
            syncedAt: now,
          },
        });
    }

    // Only a sync that reaches today makes the recent data fresh.
    const reachesToday = range.to >= today;
    const state = {
      lastSyncedAt: reachesToday || !previous ? now : previous.lastSyncedAt,
      syncedFrom: previous && previous.syncedFrom < range.from ? previous.syncedFrom : range.from,
      syncedTo: previous && previous.syncedTo > range.to ? previous.syncedTo : range.to,
      balances: reachesToday || !previous ? balances : previous.balances,
      updatedAt: now,
    };
    await tx
      .insert(bankSyncState)
      .values({ orgId, ...state })
      .onConflictDoUpdate({ target: bankSyncState.orgId, set: state });

    return gone.length;
  });

  return { range, accounts: accounts.length, saved: unique.length, removed };
}

/**
 * Makes sure FinAI's copy is recent and reaches back to `from` before a report
 * is worked out. Returns the sync state the report should describe.
 */
export async function ensureBankData(
  orgId: string,
  conn: ZohoConnection,
  from: string,
  now: Date = new Date(),
): Promise<BankSyncState | null> {
  const today = indiaDate(now);
  let state = await getBankSyncState(orgId);

  const stale = !state || now.getTime() - state.lastSyncedAt.getTime() > BANK_DATA_MAX_AGE_MS;
  if (stale) {
    const daily = dailySyncRange(today);
    const have = state?.syncedFrom ?? daily.from;
    // Re-read the recent stretch, plus anything older the report needs that FinAI has never read.
    await syncBankTransactions(
      orgId,
      conn,
      { from: from < have && from < daily.from ? from : daily.from, to: today },
      now,
    );
    state = await getBankSyncState(orgId);
  }

  if (state && from < state.syncedFrom) {
    // Fill in only the older dates; the recent ones are already fresh.
    await syncBankTransactions(orgId, conn, { from, to: addDays(state.syncedFrom, -1) }, now);
    state = await getBankSyncState(orgId);
  }
  return state;
}
