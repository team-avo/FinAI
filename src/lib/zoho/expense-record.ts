/**
 * A Zoho Books expense, as the expense list returns it, as a dashboard row.
 *
 * Most expenses in a FinAI company's books were filed from bank and card
 * statement lines, and Zoho keeps no vendor on those: `vendor_name` comes back
 * "". The vendor shown is, in order: the vendor in Zoho, the payee FinAI read
 * for that line when it categorised it, the bank for its own fees, the payee
 * in the statement text, then the account the money left from.
 *
 * The list also has no `amount` or `tax_amount`: the amount before GST is
 * `total_without_tax`.
 */
import { counterpartyKey } from "@/lib/bank/counterparty";
import { payeeFromNarration } from "@/lib/bank/narration";
import type { ExpenseRecord } from "@/lib/dashboard/types";
import type { ZohoExpense } from "./types";

export interface ExpenseContext {
  /** Zoho account id → account code. */
  accountCodes: Map<string, string>;
  /** Names of the company's bank and credit card accounts in Zoho. */
  bankAccountNames: Set<string>;
  /** The payee FinAI recorded for each statement line it filed, by bankLineKey. */
  bankPayees: Map<string, string>;
}

/** Matches a Zoho expense to the statement line it was filed from. */
export function bankLineKey(
  date: string,
  amount: number,
  description: string | null | undefined,
): string {
  const text = (description ?? "").replace(/\s+/g, " ").trim().slice(0, 500).toLowerCase();
  return `${date}|${Math.abs(amount).toFixed(2)}|${text}`;
}

const money = (n: unknown): number | null => {
  const v = Number(n);
  return n === undefined || n === null || n === "" || !Number.isFinite(v) ? null : v;
};
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * How the expense reached the books. FinAI tags the description of a purchase
 * it added from chat (src/lib/expenses/zoho.ts). Filed from a statement line,
 * or paid from a bank or card: it came in with the bank. Anything else was
 * entered in Zoho Books by hand.
 */
function sourceOf(description: string | undefined, viaBank: boolean): ExpenseRecord["source"] {
  if (/added by FinAI from WhatsApp/i.test(description ?? "")) return "whatsapp";
  if (/added by FinAI from web chat/i.test(description ?? "")) return "manual";
  return viaBank ? "bank_feed" : "zoho";
}

export function zohoExpenseToRecord(z: ZohoExpense, ctx: ExpenseContext): ExpenseRecord {
  // bcy_*: in the company's base currency (INR), whatever the bill was in.
  const listedTotal = money(z.bcy_total) ?? money(z.total);
  const beforeTax = money(z.bcy_total_without_tax) ?? money(z.total_without_tax) ?? money(z.amount);
  const tax =
    money(z.tax_amount) ??
    (listedTotal !== null && beforeTax !== null ? round2(listedTotal - beforeTax) : 0);
  const total = listedTotal ?? round2((beforeTax ?? 0) + tax);
  const amount = beforeTax ?? round2(total - tax);

  const paidThrough = z.paid_through_account_name?.trim() ?? "";
  const bankPayee = ctx.bankPayees.get(bankLineKey(z.date, total, z.description));
  const bankFee = /bank (fees|charges)/i.test(z.account_name ?? "");
  const vendorName =
    z.vendor_name?.trim() ||
    bankPayee ||
    (bankFee ? paidThrough : "") ||
    payeeFromNarration(z.description) ||
    paidThrough;

  return {
    id: z.expense_id,
    date: z.date,
    vendorName,
    vendorId:
      z.vendor_id ||
      (vendorName ? `name:${counterpartyKey(vendorName)}` : `unknown-${z.expense_id}`),
    category: z.account_name || "Uncategorized",
    categoryCode: (z.account_id && ctx.accountCodes.get(z.account_id)) || "",
    amount,
    taxAmount: tax,
    totalAmount: total,
    hasReceipt: Boolean(z.has_attachment),
    source: sourceOf(z.description, Boolean(bankPayee) || ctx.bankAccountNames.has(paidThrough)),
    notes: z.description || undefined,
  };
}
