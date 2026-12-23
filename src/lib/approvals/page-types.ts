/**
 * The approval types the portal's Approvals page lists. Home and the menu badge
 * count only these, so the badge never shows an item the page doesn't. Older
 * types (receipt categorising, bank rules) are handled on WhatsApp.
 * expense_record is a purchase sent in chat at or above the approval limit.
 */
export const APPROVALS_PAGE_TYPES = [
  "invoice_send",
  "bill_record",
  "journal_entry",
  "expense_record",
] as const;
