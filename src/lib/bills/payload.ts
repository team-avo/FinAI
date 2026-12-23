import { z } from "zod";
import { formatINR } from "@/lib/utils";
import { formatDate, type PurchaseInvoice, purchaseInvoiceSchema } from "./invoice";

/**
 * The `bill_record` approval: a vendor invoice that came in by email, waiting
 * for a YES (record it in Zoho as a bill) or NO (discard it). Pure helpers for
 * its WhatsApp wording live here too.
 */

export const billPayloadSchema = z.object({
  /** inbound_bill_emails.id (Resend's email id, or gmail:…); the invoice file is kept there. */
  inboundEmailId: z.string(),
  /** How it reached FinAI: forwarded to the bills address, or found in a connected Gmail. */
  source: z.enum(["forward", "gmail"]).optional(),
  /** Who forwarded it, or the Gmail address it was found in. */
  forwardedBy: z.string(),
  /** The vendor's email: the forwarded message's sender, or the sender of an auto-forward. */
  vendorEmail: z.string().nullable(),
  /** E.164 numbers the alert went to. Any of them may answer it. */
  notifiedNumbers: z.array(z.string()),
  fileName: z.string().nullable(),
  invoice: purchaseInvoiceSchema,
  warnings: z.array(z.string()),
  interState: z.boolean().nullable(),
  /** When it was last corrected on the Approvals page; Approve there checks it. */
  lastEditedAt: z.string().optional(),
});

export type BillPayload = z.infer<typeof billPayloadSchema>;

export function vendorLabel(inv: PurchaseInvoice): string {
  return inv.vendorName?.trim() || "an unknown vendor";
}

export function amountLabel(inv: PurchaseInvoice): string {
  if (!inv.total) return "an amount I couldn't read";
  const tax = inv.cgst + inv.sgst + inv.igst + inv.cess;
  return tax > 0 && inv.subtotal
    ? `${formatINR(inv.total)} (${formatINR(inv.subtotal)} + GST ${formatINR(tax)})`
    : formatINR(inv.total);
}

/** The WhatsApp alert, shown above the YES / NO buttons (≤ 1024 characters). */
export function billAlertText(p: BillPayload): string {
  const inv = p.invoice;
  const from = p.vendorEmail ? `${vendorLabel(inv)} (${p.vendorEmail})` : vendorLabel(inv);
  const number = inv.invoiceNumber ? `Invoice ${inv.invoiceNumber}` : "Invoice (no number)";
  const date = formatDate(inv.invoiceDate);
  const lines = [
    "🧾 *New invoice received*",
    `From: ${from}`,
    date ? `${number} · ${date}` : number,
    `Amount: ${amountLabel(inv)}`,
  ];
  if (inv.vendorGstin) lines.push(`Vendor GSTIN: ${inv.vendorGstin}`);
  lines.push(
    p.source === "gmail" ? `Found in: ${p.forwardedBy} (Gmail)` : `Forwarded by: ${p.forwardedBy}`,
  );
  const ask =
    "\nAdd it to your books? It'll go into Zoho Books as a bill, with the invoice attached.";
  let text = lines.join("\n");
  if (p.warnings.length) {
    const warn = `\n\n⚠️ ${p.warnings.join("\n⚠️ ")}`;
    text +=
      warn.length + text.length + ask.length > 1024
        ? "\n\n⚠️ Some figures don't add up; check the PDF."
        : warn;
  }
  return `${text}\n${ask}`.slice(0, 1024);
}

/** A template parameter: one line, no tabs, no long runs of spaces (Meta's rules). */
function param(s: string, max = 60): string {
  const flat = s
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat || "-";
}

/**
 * Body parameters for the approved WhatsApp template, used when the person
 * hasn't messaged FinAI in the last 24 hours:
 *   "New invoice received from {{1}} ({{2}}) for {{3}}. Add it to your books?"
 */
export function billTemplateParams(p: BillPayload): [string, string, string] {
  return [
    param(vendorLabel(p.invoice)),
    param(p.vendorEmail ?? "no email"),
    param(p.invoice.total ? amountLabel(p.invoice) : "an unread amount", 80),
  ];
}

export const BILL_APPROVE_PREFIX = "bill_approve:";
export const BILL_REJECT_PREFIX = "bill_reject:";

/** "bill_approve:<id>" / "bill_reject:<id>" from a button tap, or null. */
export function parseBillButton(
  id: string,
): { action: "approve" | "reject"; approvalId: string } | null {
  if (id.startsWith(BILL_APPROVE_PREFIX)) {
    return { action: "approve", approvalId: id.slice(BILL_APPROVE_PREFIX.length) };
  }
  if (id.startsWith(BILL_REJECT_PREFIX)) {
    return { action: "reject", approvalId: id.slice(BILL_REJECT_PREFIX.length) };
  }
  return null;
}
