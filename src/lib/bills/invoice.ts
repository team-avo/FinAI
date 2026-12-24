import { z } from "zod";
import { formatINR } from "@/lib/utils";
import { GST_STATES, gstinCheckDigit } from "@/lib/zoho/client-details";
import type { ZohoChartOfAccount, ZohoTax } from "@/lib/zoho/types";

/**
 * A vendor's purchase invoice as pency.ai reads it, and the checks done in code
 * before anyone is asked to add it to the books. Pure, so it's unit-tested.
 */

export const purchaseInvoiceSchema = z.object({
  isInvoice: z
    .boolean()
    .describe(
      "True only for a seller's invoice or bill for something bought (to pay, or already paid). False for quotes, statements, payment reminders without the invoice, newsletters and anything else.",
    ),
  vendorName: z.string().nullable().describe("The seller's business name as printed."),
  vendorGstin: z.string().nullable().describe("The seller's 15-character GSTIN, if printed."),
  vendorEmail: z.string().nullable().describe("The seller's email address, if printed."),
  buyerName: z.string().nullable().describe("The bill-to party's name."),
  buyerGstin: z.string().nullable().describe("The bill-to party's GSTIN, if printed."),
  invoiceNumber: z.string().nullable().describe("The invoice or bill number, exactly as printed."),
  invoiceDate: z.string().nullable().describe("Invoice date as YYYY-MM-DD."),
  dueDate: z.string().nullable().describe("Due date as YYYY-MM-DD, if printed."),
  currency: z.string().describe("ISO 4217 code of the amounts, e.g. INR or USD."),
  lines: z
    .array(
      z.object({
        description: z
          .string()
          .describe("What was bought. For several items at one GST rate, a short summary."),
        taxableAmount: z.number().describe("Taxable value at this rate, before GST."),
        gstRate: z
          .number()
          .describe("Total GST rate in percent (CGST + SGST, or IGST), e.g. 18. 0 if no GST."),
      }),
    )
    .describe(
      "One entry per GST rate on the invoice. Their taxable amounts add up to the subtotal.",
    ),
  subtotal: z.number().nullable().describe("Total taxable value before GST."),
  cgst: z.number().describe("Total CGST charged, 0 if none."),
  sgst: z.number().describe("Total SGST or UTGST charged, 0 if none."),
  igst: z.number().describe("Total IGST charged, 0 if none."),
  cess: z.number().describe("Total cess charged, 0 if none."),
  roundOff: z
    .number()
    .describe("Round-off as printed: negative when subtracted, 0 if there is none."),
  total: z.number().nullable().describe("The grand total payable, as printed."),
  expenseAccount: z
    .string()
    .nullable()
    .describe(
      "The expense account this purchase belongs to: exactly one name from the list given, or a short category such as 'Software subscriptions' when no list is given.",
    ),
});

export type PurchaseInvoice = z.infer<typeof purchaseInvoiceSchema>;
export type InvoiceLine = PurchaseInvoice["lines"][number];

/** GST rates in use in India (GST 2.0 kept 0.25 % and 3 %; 12 % and 28 % are on older invoices). */
export const GST_RATES = [0, 0.25, 3, 5, 12, 18, 28, 40];

const paise = (n: number) => Math.round(n * 100);
const squash = (v: string | null) => v?.replace(/[\s-]/g, "").toUpperCase() || null;

/** Tidy what the model read: GSTINs without spaces, and a line when it gave none. */
export function normaliseInvoice(inv: PurchaseInvoice): PurchaseInvoice {
  const out = {
    ...inv,
    vendorGstin: squash(inv.vendorGstin),
    buyerGstin: squash(inv.buyerGstin),
    invoiceNumber: inv.invoiceNumber?.trim() || null,
    currency: inv.currency.trim().toUpperCase() || "INR",
  };
  if (out.lines.length === 0 && out.subtotal) {
    const tax = out.cgst + out.sgst + out.igst;
    const rate = Math.round((tax / out.subtotal) * 10000) / 100;
    const snapped = GST_RATES.reduce((a, b) => (Math.abs(b - rate) < Math.abs(a - rate) ? b : a));
    out.lines = [
      {
        description: out.vendorName ? `Purchase from ${out.vendorName}` : "Purchase",
        taxableAmount: out.subtotal,
        gstRate: snapped,
      },
    ];
  }
  return out;
}

/** "27" for a GSTIN, a two-digit code, or a state's name or letter code. */
export function gstStateNumber(v: string | null | undefined): string | null {
  if (!v) return null;
  const s = v.trim();
  if (/^\d{2}/.test(s) && GST_STATES[s.slice(0, 2)]) return s.slice(0, 2);
  const lower = s.toLowerCase();
  return (
    Object.entries(GST_STATES).find(
      ([, st]) => st.code.toLowerCase() === lower || st.name.toLowerCase() === lower,
    )?.[0] ?? null
  );
}

export function validGstin(gstin: string): boolean {
  return (
    /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin) &&
    Boolean(GST_STATES[gstin.slice(0, 2)]) &&
    gstinCheckDigit(gstin.slice(0, 14)) === gstin[14]
  );
}

export interface InvoiceCheck {
  /** Reasons pency.ai can't add this bill by itself. */
  blocking: string[];
  /** What the approver should know before saying YES. */
  warnings: string[];
  /** Vendor in another state than the business (IGST), when both are known. */
  interState: boolean | null;
  /** Total GST and cess charged. */
  tax: number;
}

/**
 * Check the invoice's GST maths and details in code, not by the model's word:
 * lines add up to the subtotal, GST matches the rates, the total adds up, the
 * right kind of GST for where the vendor is, valid GSTINs, and that it's
 * addressed to this business.
 */
export function checkPurchaseInvoice(
  inv: PurchaseInvoice,
  business: { gstin?: string | null; state?: string | null },
): InvoiceCheck {
  const blocking: string[] = [];
  const warnings: string[] = [];
  const tax = inv.cgst + inv.sgst + inv.igst + inv.cess;

  if (inv.currency !== "INR") {
    blocking.push(`It's in ${inv.currency}; pency.ai only adds rupee bills, so add this one in Zoho.`);
  }
  if (!inv.total || inv.total <= 0) blocking.push("I couldn't read the invoice total.");
  if (inv.lines.length === 0) blocking.push("I couldn't read what was bought or its amounts.");

  const vendorState = inv.vendorGstin ? gstStateNumber(inv.vendorGstin) : null;
  const businessState = gstStateNumber(business.gstin) ?? gstStateNumber(business.state);
  const interState = vendorState && businessState ? vendorState !== businessState : null;

  if (inv.vendorGstin && !validGstin(inv.vendorGstin)) {
    warnings.push(
      `The vendor's GSTIN ${inv.vendorGstin} isn't valid, so you can't claim ITC on it.`,
    );
  }
  if (!inv.vendorGstin && tax > 0) {
    warnings.push("GST is charged but the vendor's GSTIN isn't on the invoice.");
  }
  const ownGstin = squash(business.gstin ?? null);
  if (inv.buyerGstin && ownGstin && inv.buyerGstin !== ownGstin) {
    warnings.push(
      `It's billed to GSTIN ${inv.buyerGstin}, not yours (${ownGstin}), so you can't claim ITC on it.`,
    );
  }
  if (!inv.invoiceNumber) warnings.push("There's no invoice number on it.");

  if (inv.lines.length > 0 && inv.total) {
    const linesTotal = inv.lines.reduce((s, l) => s + paise(l.taxableAmount), 0);
    if (inv.subtotal != null && Math.abs(linesTotal - paise(inv.subtotal)) > 100) {
      warnings.push(
        `The items add up to ${formatINR(linesTotal / 100)}, but the subtotal says ${formatINR(inv.subtotal)}.`,
      );
    }
    const gst = paise(inv.cgst + inv.sgst + inv.igst);
    const expected = inv.lines.reduce((s, l) => s + paise((l.taxableAmount * l.gstRate) / 100), 0);
    if (Math.abs(gst - expected) > Math.max(100, Math.round(expected * 0.005))) {
      warnings.push(
        `GST doesn't add up: the rates give ${formatINR(expected / 100)}, but ${formatINR(gst / 100)} is charged.`,
      );
    }
    const odd = inv.lines.filter((l) => !GST_RATES.includes(l.gstRate)).map((l) => `${l.gstRate}%`);
    if (odd.length) warnings.push(`${odd.join(", ")} isn't a GST rate.`);
    const sum =
      (inv.subtotal != null ? paise(inv.subtotal) : linesTotal) + paise(tax + inv.roundOff);
    if (Math.abs(sum - paise(inv.total)) > 100) {
      warnings.push(
        `The total doesn't add up: subtotal and GST come to ${formatINR(sum / 100)}, but the total says ${formatINR(inv.total)}.`,
      );
    }
  }

  if (inv.igst > 0 && (inv.cgst > 0 || inv.sgst > 0)) {
    warnings.push("It charges both IGST and CGST/SGST.");
  }
  if (Math.abs(paise(inv.cgst) - paise(inv.sgst)) > 50) {
    warnings.push("CGST and SGST should be equal, but they aren't.");
  }
  if (interState !== null && vendorState && businessState) {
    const vendor = GST_STATES[vendorState].name;
    const own = GST_STATES[businessState].name;
    if (interState && inv.cgst + inv.sgst > 0) {
      warnings.push(
        `The vendor is in ${vendor} and you're in ${own}, so it should be IGST, not CGST + SGST.`,
      );
    }
    if (!interState && inv.igst > 0) {
      warnings.push(
        `You and the vendor are both in ${own}, so it should be CGST + SGST, not IGST.`,
      );
    }
  }

  return { blocking, warnings, interState, tax };
}

const EXPENSE_TYPES = new Set(["expense", "cost_of_goods_sold", "other_expense"]);
const FALLBACK_ACCOUNTS = ["other expenses", "general expenses", "miscellaneous expenses"];

/** The expense account to book the bill to: the model's pick when it's real, else a best match. */
export function chooseExpenseAccount(
  accounts: ZohoChartOfAccount[],
  hint: string | null,
): ZohoChartOfAccount | null {
  const expense = accounts.filter(
    (a) => EXPENSE_TYPES.has(a.account_type) && a.is_active !== false,
  );
  if (expense.length === 0) return null;
  const name = (a: ZohoChartOfAccount) => a.account_name.trim().toLowerCase();
  const want = hint?.trim().toLowerCase() ?? "";
  if (want) {
    const exact = expense.find((a) => name(a) === want);
    if (exact) return exact;
    const words = new Set(want.split(/[^a-z0-9]+/).filter((w) => w.length > 2));
    let best: ZohoChartOfAccount | null = null;
    let bestScore = 0;
    for (const a of expense) {
      const score = name(a)
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 2 && words.has(w)).length;
      if (score > bestScore) {
        best = a;
        bestScore = score;
      }
    }
    if (best) return best;
  }
  for (const fallback of FALLBACK_ACCOUNTS) {
    const a = expense.find((x) => name(x) === fallback);
    if (a) return a;
  }
  return expense[0];
}

/** The Zoho tax for a bill line: IGST across states, the CGST + SGST group within one. */
export function pickPurchaseTax(
  taxes: ZohoTax[],
  rate: number,
  interState: boolean,
): ZohoTax | null {
  return (
    taxes.find((t) =>
      interState
        ? t.tax_specific_type === "igst" && t.tax_percentage === rate
        : t.tax_type === "tax_group" && t.tax_percentage === rate,
    ) ?? null
  );
}

/** "2026-12-12" → "12 Dec 2026"; anything else as given. */
export function formatDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}
