import type { BankBalance, NewBankTransaction, ZohoConnection } from "@/lib/db/schema";
import { zohoFetchAll } from "./client";
import type { ZohoBankAccount } from "./types";

/**
 * Reading bank statements out of Zoho Books. The bank feed (or a statement the
 * client uploads) lands in Zoho's Banking module; these calls copy it out so
 * FinAI can work out the P&L. Read-only: nothing here changes Zoho.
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
  return [...new Map([...filed, ...uncategorized].map((t) => [t.transaction_id, t])).values()];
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
