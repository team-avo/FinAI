/**
 * Pure helpers for the WhatsApp invoice flow: phone comparison and the YES/NO
 * decision parser. Kept free of DB/IO imports so they can be unit-tested.
 *
 * Who may invoice by chat used to be the WHATSAPP_INVOICE_SENDERS allow-list;
 * it's now the per-number `canInvoice` flag on whatsapp_links (see
 * ./sender-links).
 */

/** Keep only digits so "+91 98…" and "9198…" compare equal. */
export function normalizePhone(p: string): string {
  return p.replace(/\D/g, "");
}

/** Does this text read as an approve / reject decision? (for the YES/NO path) */
export function parseDecisionText(text: string): "approve" | "reject" | null {
  const t = text.trim().toLowerCase();
  if (["yes", "y", "approve", "approved", "ok", "okay", "send", "confirm"].includes(t)) {
    return "approve";
  }
  if (["no", "n", "reject", "rejected", "cancel", "decline"].includes(t)) {
    return "reject";
  }
  return null;
}
