import type { BankBalance, NewBankTransaction, ZohoConnection } from "@/lib/db/schema";
import { zohoFetch, zohoFetchAll } from "./client";
import type { ZohoBankAccount } from "./types";

/**
 * Zoho Books' Banking module. The bank feed (or a statement the client
 * uploads) lands there; the list calls copy it out so FinAI can work out the
 * P&L. The write calls at the end add a bank account and file statement lines
 * under a category, each only after the user has said so on WhatsApp.
 */

/** One line of GET /banktransactions. Only the fields FinAI reads. */
export interface ZohoBankTransaction {
  transaction_id: string;
  date: string; // YYYY-MM-DD
  amount: number;
  /** deposit, expense, customer_payment, vendor_payment, transfer_fund, … */
  transaction_type?: string;
  /** uncategorized | categorized | matched | manually_added | excluded */
  status?: string;
  account_id: string;
  account_name?: string;
  /**
   * From the books' side: "debit" puts money into the bank account, "credit"
   * takes it out. (A bank statement says it the other way round; Zoho flips it
   * on import. Checked against an imported statement.)
   */
  debit_or_credit?: string;
  /** The account Zoho filed the transaction under, once it's categorised. */
  offset_account_name?: string;
  payee?: string;
  customer_name?: string;
  vendor_name?: string;
  description?: string;
  reference_number?: string;
}

const STATEMENT_ACCOUNT_TYPES = new Set(["bank", "credit_card", "creditcard"]);

/** The org's bank and credit-card accounts: the ones a bank feed fills. */
export async function listZohoStatementAccounts(conn: ZohoConnection): Promise<ZohoBankAccount[]> {
  const accounts = await zohoFetchAll<ZohoBankAccount>(
    conn,
    "/bankaccounts",
    "bankaccounts",
    {},
    2,
    200,
  );
  return accounts.filter((a) => STATEMENT_ACCOUNT_TYPES.has(a.account_type));
}

/**
 * Every transaction in one account between two dates (inclusive), whatever its
 * status. Zoho's "Status.All" view leaves out uncategorised statement lines,
 * which is everything a fresh bank feed brings in, so those are read separately.
 */
export async function listZohoBankTransactions(
  conn: ZohoConnection,
  accountId: string,
  range: { from: string; to: string },
): Promise<ZohoBankTransaction[]> {
  const list = (status: { filter_by: string } | { status: string }) =>
    zohoFetchAll<ZohoBankTransaction>(
      conn,
      "/banktransactions",
      "banktransactions",
      {
        query: {
          account_id: accountId,
          date_start: range.from,
          date_end: range.to,
          sort_column: "date",
          ...status,
        },
      },
      50,
      200,
    );
  const [filed, uncategorized] = await Promise.all([
    list({ filter_by: "Status.All" }),
    list({ status: "uncategorized" }),
  ]);
  // Zoho can return lines outside the dates asked for (seen with the
  // "Status.All" view), so keep only the range asked for.
  return [
    ...new Map([...filed, ...uncategorized].map((t) => [t.transaction_id, t])).values(),
  ].filter((t) => t.date >= range.from && t.date <= range.to);
}

// Used only when Zoho leaves out debit_or_credit.
const MONEY_OUT_TYPES = new Set([
  "expense",
  "vendor_payment",
  "owner_drawings",
  "card_payment",
  "credit_note_refund",
  "payment_refund",
  "withdrawal",
]);

/** The FinAI row for one Zoho bank transaction, or null if it has no usable amount or date. */
export function toBankTransactionRow(
  orgId: string,
  account: Pick<ZohoBankAccount, "account_id" | "account_name">,
  t: ZohoBankTransaction,
): NewBankTransaction | null {
  const amount = Math.abs(Number(t.amount));
  if (!t.transaction_id || !/^\d{4}-\d{2}-\d{2}$/.test(t.date ?? "") || !Number.isFinite(amount)) {
    return null;
  }
  const side = t.debit_or_credit?.toLowerCase();
  const out =
    side === "credit" ||
    (side !== "debit" && MONEY_OUT_TYPES.has((t.transaction_type ?? "").toLowerCase()));

  return {
    orgId,
    zohoTransactionId: t.transaction_id,
    zohoAccountId: account.account_id,
    accountName: (t.account_name || account.account_name).slice(0, 255),
    date: t.date,
    amount: amount.toFixed(2),
    direction: out ? "out" : "in",
    zohoStatus: (t.status || "uncategorized").toLowerCase(),
    transactionType: t.transaction_type?.toLowerCase().slice(0, 48) || null,
    category: t.offset_account_name?.slice(0, 255) || null,
    payee: (t.payee || t.customer_name || t.vendor_name)?.slice(0, 255) || null,
    description: t.description || null,
    referenceNumber: t.reference_number?.slice(0, 120) || null,
  };
}

/** An account's balances and bank-feed health, as FinAI keeps them after a sync. */
export function toBankBalance(a: ZohoBankAccount): BankBalance {
  const refreshed = [a.feeds_last_refresh_date, a.feeds_last_refresh_time]
    .filter(Boolean)
    .join(" ");
  const hasFeed = Boolean(refreshed || a.feed_status);
  const days = a.consent_info?.consent_remaining_days;
  const expired = a.consent_info?.is_consent_expired;
  return {
    accountId: a.account_id,
    name: a.account_name,
    balance: Number(a.balance ?? 0),
    bankBalance: hasFeed ? Number(a.bank_balance ?? 0) : null,
    uncategorized: Number(a.uncategorized_transactions ?? 0),
    feedLastRefreshed: refreshed || null,
    feedStatus: a.feed_status || null,
    needsOtp: a.mfa_required === true,
    consentDaysLeft:
      days !== undefined && days !== "" && Number.isFinite(Number(days)) ? Number(days) : null,
    consentExpired: expired === true || expired === "true",
  };
}

/** One account in the chart of accounts. Only the fields FinAI reads. */
export interface ZohoChartAccount {
  account_id: string;
  account_name: string;
  /** expense, cost_of_goods_sold, other_expense, income, other_income, equity, bank, … */
  account_type: string;
  is_active?: boolean;
}

/** The org's active accounts: the categories a bank line can be filed under. */
export async function listZohoChartOfAccounts(conn: ZohoConnection): Promise<ZohoChartAccount[]> {
  return zohoFetchAll<ZohoChartAccount>(
    conn,
    "/chartofaccounts",
    "chartofaccounts",
    { query: { filter_by: "AccountType.Active" } },
    5,
    200,
  );
}

/**
 * Add a bank or credit card account in Zoho Books. Only the last four digits
 * of the number are kept, the way statements print it, so a later statement
 * for the same account is recognised.
 */
export async function createZohoBankAccount(
  conn: ZohoConnection,
  account: { name: string; type: "bank" | "credit_card"; last4?: string; bankName?: string },
): Promise<ZohoBankAccount> {
  const res = await zohoFetch<{ bankaccount: ZohoBankAccount }>(conn, "/bankaccounts", {
    method: "POST",
    body: {
      account_name: account.name,
      account_type: account.type,
      ...(account.last4 ? { account_number: `XXXX${account.last4}` } : {}),
      ...(account.bankName ? { bank_name: account.bankName } : {}),
    },
  });
  return res.bankaccount;
}

/** What to file one uncategorised statement line as. */
export type ZohoCategorisation =
  | {
      /** Money out, filed under an expense account. */
      kind: "expense";
      expenseAccountId: string;
    }
  | {
      /**
       * Any other kind Zoho files straight from Banking. Money comes from
       * `fromAccountId` and goes to `toAccountId`: for money in, the bank
       * account is the "to" side; for money out, the "from" side.
       */
      kind: "transfer";
      transactionType:
        | "transfer_fund"
        | "card_payment"
        | "owner_drawings"
        | "owner_contribution"
        | "other_income"
        | "interest_income";
      fromAccountId: string;
      toAccountId: string;
    };

/** File one uncategorised statement line in a bank account under a category. */
export async function categoriseZohoBankLine(
  conn: ZohoConnection,
  line: {
    transactionId: string;
    bankAccountId: string;
    date: string;
    amount: number;
    description?: string | null;
    reference?: string | null;
  },
  as: ZohoCategorisation,
): Promise<void> {
  const common = {
    date: line.date,
    amount: line.amount,
    ...(line.description ? { description: line.description.slice(0, 500) } : {}),
    ...(line.reference ? { reference_number: line.reference.slice(0, 100) } : {}),
  };
  const id = encodeURIComponent(line.transactionId);
  if (as.kind === "expense") {
    await zohoFetch(conn, `/banktransactions/uncategorized/${id}/categorize/expenses`, {
      method: "POST",
      body: {
        account_id: as.expenseAccountId,
        paid_through_account_id: line.bankAccountId,
        ...common,
      },
    });
    return;
  }
  await zohoFetch(conn, `/banktransactions/uncategorized/${id}/categorize`, {
    method: "POST",
    body: {
      transaction_type: as.transactionType,
      from_account_id: as.fromAccountId,
      to_account_id: as.toAccountId,
      ...common,
    },
  });
}
