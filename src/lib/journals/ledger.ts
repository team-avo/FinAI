import { and, eq, sql } from "drizzle-orm";
import { createJournalEntry } from "@/lib/accounting/journal";
import { db } from "@/lib/db/client";
import {
  chartOfAccounts,
  journalEntries,
  journalLines,
  type ZohoConnection,
} from "@/lib/db/schema";
import { BOOKS_LABEL, getBooksSystem, zohoBooks } from "@/lib/books";
import { getFreshConnection } from "@/lib/zoho/auth";
import { zohoFetch, zohoFetchAll } from "@/lib/zoho/client";
import type { ZohoChartOfAccount } from "@/lib/zoho/types";
import {
  type AccountGroup,
  type LedgerAccount,
  type NewAccountKind,
  normaliseName,
} from "./accounts";

/**
 * The books a journal entry is posted to. A business with Zoho Books connected
 * keeps its books there, so journals go to Zoho as manual journals; everyone
 * else gets them in FinAI's own double-entry ledger.
 */

export interface PostableLine {
  accountId: string;
  /** Rupees, rounded to paise. Exactly one of debit/credit is above zero. */
  debit: number;
  credit: number;
  description?: string;
}

export interface PostableEntry {
  /** YYYY-MM-DD */
  date: string;
  narration: string;
  reference?: string;
  lines: PostableLine[];
}

export interface Ledger {
  kind: "zoho" | "finai";
  /** Where the entry lands, in words for the user. */
  label: string;
  zohoConnectionId?: string;
  listAccounts(): Promise<LedgerAccount[]>;
  createAccount(name: string, kind: NewAccountKind): Promise<LedgerAccount>;
  /** Debits minus credits on the account so far. */
  debitMinusCredit(account: LedgerAccount): Promise<number>;
  post(entry: PostableEntry): Promise<{ id: string; number?: string }>;
}

// ─── FinAI's own ledger ──────────────────────────────────────────────────────

/** Where a new account sits in FinAI's chart (see src/lib/db/seed/coa.ts). */
const FINAI_PARENT: Record<NewAccountKind, { code: string; type: AccountGroup }> = {
  prepaid: { code: "1600", type: "asset" },
  current_asset: { code: "1000", type: "asset" },
  fixed_asset: { code: "1900", type: "asset" },
  current_liability: { code: "2000", type: "liability" },
  long_term_liability: { code: "2900", type: "liability" },
  equity: { code: "3000", type: "equity" },
  income: { code: "4900", type: "income" },
  expense: { code: "6000", type: "expense" },
};

/** The first unused code after the parent's (1601, 1602…). */
export function nextChildCode(parentCode: string, used: Set<string>): string {
  const base = Number(parentCode);
  for (let n = base + 1; n < base + 100; n++) {
    if (!used.has(String(n))) return String(n);
  }
  throw new Error(`No free account code under ${parentCode}.`);
}

function finaiAccount(row: typeof chartOfAccounts.$inferSelect): LedgerAccount {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    group: row.type,
    // 1100–1199 is Cash & Bank in FinAI's chart.
    isCashOrBank: /^11\d\d$/.test(row.code),
  };
}

export function finaiLedger(orgId: string): Ledger {
  return {
    kind: "finai",
    label: "pency.ai's books",

    async listAccounts() {
      const rows = await db.select().from(chartOfAccounts).where(eq(chartOfAccounts.orgId, orgId));
      return rows.map(finaiAccount);
    },

    async createAccount(name, kind) {
      const rows = await db.select().from(chartOfAccounts).where(eq(chartOfAccounts.orgId, orgId));
      const same = rows.find((r) => normaliseName(r.name) === normaliseName(name));
      if (same) return finaiAccount(same);

      const parent = FINAI_PARENT[kind];
      const parentRow = rows.find((r) => r.code === parent.code);
      const [row] = await db
        .insert(chartOfAccounts)
        .values({
          orgId,
          code: nextChildCode(parent.code, new Set(rows.map((r) => r.code))),
          name: name.trim(),
          type: parent.type,
          parentId: parentRow?.id ?? null,
          description: "Opened by FinAI for a journal entry",
        })
        .returning();
      return finaiAccount(row);
    },

    async debitMinusCredit(account) {
      const [row] = await db
        .select({
          debit: sql<string>`coalesce(sum(${journalLines.debit}), 0)`,
          credit: sql<string>`coalesce(sum(${journalLines.credit}), 0)`,
        })
        .from(journalLines)
        .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
        .where(and(eq(journalEntries.orgId, orgId), eq(journalLines.accountId, account.id)));
      return Number(row?.debit ?? 0) - Number(row?.credit ?? 0);
    },

    async post(entry) {
      const id = await createJournalEntry({
        orgId,
        // Dates are stored as UTC midnight across FinAI.
        date: new Date(`${entry.date}T00:00:00.000Z`),
        sourceType: "manual",
        narration: entry.narration.slice(0, 500),
        lines: entry.lines.map((l) => ({
          accountId: l.accountId,
          debit: l.debit,
          credit: l.credit,
          narration: l.description?.slice(0, 255),
        })),
      });
      return { id };
    },
  };
}

// ─── Zoho Books ──────────────────────────────────────────────────────────────

const ZOHO_GROUP: Record<string, AccountGroup> = {
  other_asset: "asset",
  other_current_asset: "asset",
  cash: "asset",
  bank: "asset",
  fixed_asset: "asset",
  accounts_receivable: "asset",
  stock: "asset",
  payment_clearing: "asset",
  prepaid_card: "asset",
  input_tax: "asset",
  intangible_asset: "asset",
  non_current_asset: "asset",
  other_current_liability: "liability",
  credit_card: "liability",
  long_term_liability: "liability",
  other_liability: "liability",
  accounts_payable: "liability",
  output_tax: "liability",
  non_current_liability: "liability",
  equity: "equity",
  income: "income",
  other_income: "income",
  expense: "expense",
  cost_of_goods_sold: "expense",
  other_expense: "expense",
};

/** Zoho's account type in one of the five groups; unknown types go by their name. */
export function zohoGroup(accountType: string): AccountGroup {
  const known = ZOHO_GROUP[accountType];
  if (known) return known;
  const t = accountType.toLowerCase();
  if (t.includes("liabilit") || t.includes("payable")) return "liability";
  if (t.includes("equity")) return "equity";
  if (t.includes("income")) return "income";
  if (t.includes("expense") || t.includes("cost")) return "expense";
  return "asset";
}

const ZOHO_CASH_OR_BANK = new Set(["bank", "cash", "credit_card", "payment_clearing"]);

const ZOHO_TYPE: Record<NewAccountKind, string> = {
  prepaid: "other_current_asset",
  current_asset: "other_current_asset",
  fixed_asset: "fixed_asset",
  current_liability: "other_current_liability",
  long_term_liability: "long_term_liability",
  equity: "equity",
  income: "other_income",
  expense: "expense",
};

export function zohoAccount(a: ZohoChartOfAccount): LedgerAccount {
  return {
    id: a.account_id,
    name: a.account_name,
    code: a.account_code || null,
    group: zohoGroup(a.account_type),
    isCashOrBank: ZOHO_CASH_OR_BANK.has(a.account_type),
  };
}

interface ZohoJournal {
  journal_id: string;
  entry_number?: string;
  status?: string;
}

export function zohoLedger(conn: ZohoConnection): Ledger {
  return {
    kind: "zoho",
    label: "Zoho Books",
    zohoConnectionId: conn.id,

    async listAccounts() {
      const all = await zohoFetchAll<ZohoChartOfAccount>(
        conn,
        "/chartofaccounts",
        "chartofaccounts",
        {},
        5,
        200,
      );
      return all.filter((a) => a.is_active !== false).map(zohoAccount);
    },

    async createAccount(name, kind) {
      const data = await zohoFetch<{
        chart_of_account?: ZohoChartOfAccount;
        account?: ZohoChartOfAccount;
      }>(conn, "/chartofaccounts", {
        method: "POST",
        body: { account_name: name.trim(), account_type: ZOHO_TYPE[kind] },
      });
      const created = data.chart_of_account ?? data.account;
      if (!created?.account_id) throw new Error(`Zoho didn't return the new account "${name}".`);
      return zohoAccount({ ...created, account_type: created.account_type ?? ZOHO_TYPE[kind] });
    },

    async debitMinusCredit(account) {
      // Zoho gives the balance as a positive closing_balance plus the side it
      // sits on (isdebit). The account's own transaction list is cut short, so
      // adding it up would be wrong.
      const data = await zohoFetch<{
        chart_of_account?: { closing_balance?: number | string; isdebit?: boolean };
      }>(conn, `/chartofaccounts/${account.id}`);
      const a = data.chart_of_account;
      if (a?.closing_balance == null) {
        throw new Error("Zoho didn't return the account's balance.");
      }
      const amount = Math.abs(Number(String(a.closing_balance).replace(/,/g, "")) || 0);
      return Math.round((a.isdebit ? amount : -amount) * 100) / 100;
    },

    async post(entry) {
      const data = await zohoFetch<{ journal: ZohoJournal }>(conn, "/journals", {
        method: "POST",
        body: {
          journal_date: entry.date,
          reference_number: entry.reference,
          notes: entry.narration,
          status: "published",
          line_items: entry.lines.map((l) => ({
            account_id: l.accountId,
            debit_or_credit: l.debit > 0 ? "debit" : "credit",
            amount: l.debit > 0 ? l.debit : l.credit,
            description: l.description,
          })),
        },
      });
      const journal = data.journal;
      // A journal left as a draft doesn't touch the books, so publish it.
      if (journal.status === "draft") {
        await zohoFetch(conn, `/journals/${journal.journal_id}/status/publish`, { method: "POST" });
      }
      return { id: journal.journal_id, number: journal.entry_number };
    },
  };
}

// ─── Picking the books ───────────────────────────────────────────────────────

/** Zoho Books when the company keeps its books there (see zohoBooks), else FinAI's ledger. */
export async function ledgerForOrg(orgId: string, userId?: string | null): Promise<Ledger> {
  const conn = await zohoBooks(userId, orgId);
  return conn ? zohoLedger(conn) : finaiLedger(orgId);
}

/** The same books a draft was prepared against. */
export async function ledgerForDraft(
  orgId: string,
  draft: { ledger: "zoho" | "finai"; zohoConnectionId?: string | null },
): Promise<Ledger> {
  if (draft.ledger === "finai") return finaiLedger(orgId);
  // Drafted for Zoho, but the company has since moved its books elsewhere.
  const system = await getBooksSystem(orgId);
  if (system === "tally" || system === "finai") {
    throw new Error(
      `This journal was drafted for Zoho Books, but the company now keeps its books in ${BOOKS_LABEL[system]}. Reject it and send it again.`,
    );
  }
  if (!draft.zohoConnectionId)
    throw new Error("This journal was drafted for Zoho Books without a connection.");
  return zohoLedger(await getFreshConnection(draft.zohoConnectionId));
}
