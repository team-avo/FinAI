import { normalizeExpenseGst } from "@/lib/accounting/gst";
import {
  chooseExpenseAccount,
  gstStateNumber,
  pickPurchaseTax,
  validGstin,
} from "@/lib/bills/invoice";
import { findOrCreateZohoVendor } from "@/lib/bills/record";
import type { ZohoConnection } from "@/lib/db/schema";
import { indiaToday } from "@/lib/journals/form";
import { formatINR } from "@/lib/utils";
import { dropCachedAggregate } from "@/lib/zoho/aggregator";
import { listZohoAccounts } from "@/lib/zoho/bills";
import { ZohoApiError } from "@/lib/zoho/client";
import { GST_STATES } from "@/lib/zoho/client-details";
import { type CreateZohoExpenseBody, createZohoExpense } from "@/lib/zoho/expenses";
import { getZohoOrganisationState, listZohoTaxes } from "@/lib/zoho/invoices";
import type { ZohoChartOfAccount } from "@/lib/zoho/types";

/**
 * A purchase recorded from chat (WhatsApp or the web assistant), added to Zoho
 * Books as an expense when the company's books are in Zoho. Zoho is then the
 * one place it lives: the Bills & expenses page reads it from there.
 */

/** What the recordExpense tool collects, plus the account the money left from. */
export interface ChatPurchase {
  date?: string;
  vendorName?: string;
  categoryDescription: string;
  /** Before GST. */
  amount: number;
  cgst: number;
  sgst: number;
  igst: number;
  vendorGstin?: string;
  vendorInvoiceNumber?: string;
  invoiceDate?: string;
  notes?: string;
}

export type PurchaseChannel = "whatsapp" | "web";

/** Where the money came from, as the user said it or as resolved. */
export interface PaidThrough {
  accountId: string;
  name: string;
}

/** Account types money can be paid from in Zoho Books. */
const PAYMENT_TYPES = new Set([
  "bank",
  "cash",
  "credit_card",
  "other_current_asset",
  "other_current_liability",
  "equity",
]);
/** The ones worth offering when asking where the money came from. */
const OFFERED_TYPES = new Set(["bank", "cash", "credit_card"]);
/** Zoho's holding account for cheques and cash not yet banked: never a payer. */
const NOT_A_PAYER = new Set(["undeposited funds"]);

/** Words that say nothing about which account it was. */
const FILLER = new Set([
  "paid",
  "from",
  "via",
  "using",
  "with",
  "the",
  "our",
  "account",
  "through",
  "and",
]);
const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !FILLER.has(w));

/** What the user calls a kind of account, by its Zoho type. */
const KIND_WORDS: [RegExp, string][] = [
  [/\b(cash|petty)\b/, "cash"],
  [/\bcredit\s*card\b|\bcc\b/, "credit_card"],
  [
    /\b(bank|upi|gpay|google pay|phonepe|paytm|neft|imps|rtgs|net ?banking|debit card|cheque)\b/,
    "bank",
  ],
  [/\bcard\b/, "credit_card"],
];

/**
 * The account a purchase was paid from, from what the user said ("HDFC",
 * "cash", "credit card"), or the accounts to ask about when it's unclear.
 * Pure: the caller fetches the chart of accounts.
 */
export function choosePaidThrough(
  accounts: ZohoChartOfAccount[],
  said: string | null | undefined,
): { account: ZohoChartOfAccount } | { ask: string[] } {
  const payers = accounts.filter(
    (a) =>
      PAYMENT_TYPES.has(a.account_type) &&
      a.is_active !== false &&
      !NOT_A_PAYER.has(a.account_name.trim().toLowerCase()),
  );
  const offered = payers.filter((a) => OFFERED_TYPES.has(a.account_type));
  const ask = { ask: offered.map((a) => a.account_name) };
  const want = said?.trim().toLowerCase() ?? "";
  if (!want) return ask;

  const exact = payers.find((a) => a.account_name.trim().toLowerCase() === want);
  if (exact) return { account: exact };

  // Words of the account's name: "HDFC" → "HDFC Bank Current Account".
  const said_ = new Set(words(want));
  let best: ZohoChartOfAccount[] = [];
  let bestScore = 0;
  for (const a of payers) {
    const score = words(a.account_name).filter((w) => said_.has(w)).length;
    if (score > bestScore) {
      best = [a];
      bestScore = score;
    } else if (score === bestScore && score > 0) {
      best.push(a);
    }
  }
  // "cash" alone matches "Petty Cash" by name; prefer a name match only when
  // it's one account, else fall through to the kind of account.
  if (best.length === 1) return { account: best[0] };

  // A kind of account ("cash", "card", "UPI"): fine when the company has one.
  for (const [re, type] of KIND_WORDS) {
    if (!re.test(want)) continue;
    const ofKind = (best.length > 1 ? best : payers).filter((a) => a.account_type === type);
    if (ofKind.length === 1) return { account: ofKind[0] };
    if (ofKind.length > 1) return { ask: ofKind.map((a) => a.account_name) };
    break;
  }
  if (best.length > 1) return { ask: best.map((a) => a.account_name) };
  return ask;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Marks an expense FinAI added, so the dashboard can say where it came from. */
export const ADDED_FROM: Record<PurchaseChannel, string> = {
  whatsapp: "added by FinAI from WhatsApp",
  web: "added by FinAI from web chat",
};

/** The expense's description in Zoho: what it was for, and who added it. At most 100 characters. */
export function expenseDescription(p: ChatPurchase, channel: PurchaseChannel): string {
  const tag = ` · ${ADDED_FROM[channel]}`;
  const what = (p.notes?.trim() || p.categoryDescription.trim() || "Purchase").replace(/\s+/g, " ");
  const room = 100 - tag.length;
  return `${what.length > room ? `${what.slice(0, room - 1)}…` : what}${tag}`;
}

/** A reason the purchase couldn't go into Zoho, worded for the person who sent it. */
export class PurchaseRecordError extends Error {
  override name = "PurchaseRecordError";
}

export interface ZohoPurchaseResult {
  status: "recorded";
  expenseId: string;
  total: number;
  vendorName: string | null;
  accountName: string;
  paidThrough: string;
  /** Set when GST was paid but can't be claimed (no valid GSTIN), so it's in the cost. */
  gstInCost: number | null;
  message: string;
}

/** Look up where the money came from, or the accounts to ask about. */
export async function resolvePaidThrough(
  conn: ZohoConnection,
  said: string | null | undefined,
): Promise<{ paidThrough: PaidThrough } | { ask: string[] }> {
  const picked = choosePaidThrough(await listZohoAccounts(conn), said);
  if ("ask" in picked) return picked;
  return {
    paidThrough: { accountId: picked.account.account_id, name: picked.account.account_name },
  };
}

/** Add a purchase to Zoho Books as an expense paid from `paidThrough`. */
export async function recordPurchaseInZoho(
  conn: ZohoConnection,
  p: ChatPurchase,
  paidThrough: PaidThrough,
  channel: PurchaseChannel,
): Promise<ZohoPurchaseResult> {
  // Never post the model's raw tax split: recompute it (throws on a split that
  // doesn't match a GST rate).
  const gst = normalizeExpenseGst({ amount: p.amount, cgst: p.cgst, sgst: p.sgst, igst: p.igst });
  const gstin = p.vendorGstin?.replace(/\s/g, "").toUpperCase() || null;
  const registered = Boolean(gstin && validGstin(gstin));
  const claimable = gst.taxAmount > 0 && registered;

  try {
    const [accounts, taxes, businessStateName] = await Promise.all([
      listZohoAccounts(conn),
      claimable ? listZohoTaxes(conn) : Promise.resolve([]),
      claimable ? getZohoOrganisationState(conn) : Promise.resolve(undefined),
    ]);
    const account = chooseExpenseAccount(accounts, p.categoryDescription);
    if (!account) {
      throw new PurchaseRecordError("Zoho Books has no expense account to put this in.");
    }

    const vendor = p.vendorName?.trim()
      ? await findOrCreateZohoVendor(conn, { name: p.vendorName, gstin: registered ? gstin : null })
      : null;

    const body: CreateZohoExpenseBody = {
      account_id: account.account_id,
      paid_through_account_id: paidThrough.accountId,
      date: p.invoiceDate || p.date || indiaToday(),
      // GST that can't be claimed is part of what the purchase cost.
      amount: round2(claimable ? p.amount : p.amount + gst.taxAmount),
      is_inclusive_tax: false,
      vendor_id: vendor?.contact_id,
      reference_number: p.vendorInvoiceNumber?.trim().slice(0, 100) || undefined,
      description: expenseDescription(p, channel),
    };
    if (claimable && gstin) {
      const vendorState = gstStateNumber(gstin);
      const businessState = gstStateNumber(businessStateName);
      const interState =
        vendorState && businessState ? vendorState !== businessState : gst.isInterstate;
      const tax = pickPurchaseTax(taxes, gst.gstRate, interState);
      if (!tax) {
        throw new PurchaseRecordError(
          `Zoho Books has no ${gst.gstRate}% ${interState ? "IGST" : "GST"} rate set up (Settings → Taxes), so I couldn't add the purchase.`,
        );
      }
      body.tax_id = tax.tax_id;
      body.gst_no = gstin;
      if (vendorState) body.source_of_supply = GST_STATES[vendorState].code;
      if (businessState) body.destination_of_supply = GST_STATES[businessState].code;
    }

    const expense = await createZohoExpense(conn, body);
    await dropCachedAggregate(conn).catch(() => {});

    const total = Number(expense.total ?? expense.bcy_total) || round2(p.amount + gst.taxAmount);
    const gstInCost = gst.taxAmount > 0 && !claimable ? gst.taxAmount : null;
    const vendorName = vendor?.contact_name ?? null;
    return {
      status: "recorded",
      expenseId: expense.expense_id,
      total,
      vendorName,
      accountName: account.account_name,
      paidThrough: paidThrough.name,
      gstInCost,
      message:
        `Added to Zoho Books: ${formatINR(total)}${vendorName ? ` to ${vendorName}` : ""}, ` +
        `booked to ${account.account_name}, paid from ${paidThrough.name}.` +
        (gstInCost
          ? ` The GST (${formatINR(gstInCost)}) is part of the cost: there's no valid GSTIN to claim it against.`
          : ""),
    };
  } catch (err) {
    if (err instanceof ZohoApiError && err.reason) {
      throw new PurchaseRecordError(`Zoho Books didn't accept the purchase: ${err.reason}`);
    }
    throw err;
  }
}
