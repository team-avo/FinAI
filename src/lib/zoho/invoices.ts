import type { ZohoConnection } from "@/lib/db/schema";
import { zohoFetch, zohoFetchAll, zohoFetchBinary } from "./client";
import type { ZohoContactPayload } from "./client-details";
import type { ZohoContact, ZohoInvoice, ZohoInvoiceComment, ZohoTax } from "./types";

/**
 * Zoho Books invoice operations for the WhatsApp "invoice-by-chat" workflow.
 *
 * The flow (see research_notes/finai-whatsapp-invoice-spec.md):
 *   1. searchZohoCustomers — resolve the client the user named.
 *   2. createZohoDraftInvoice — create it as a DRAFT (nothing leaves Zoho yet).
 *   3. getZohoInvoicePdf — bytes to send to the user on WhatsApp for approval.
 *   4. emailZohoInvoice — on approval, Zoho emails the client and marks it sent.
 *   5. voidZohoInvoice — on rejection, void the draft so none pile up.
 *
 * Every call reuses `zohoFetch`/`zohoFetchBinary`, which inject organization_id
 * and refresh the access token, so callers only pass the connection.
 */

export interface DraftInvoiceLine {
  /** Line label shown on the invoice (e.g. "October retainer"). */
  name: string;
  description?: string;
  rate: number;
  quantity?: number;
  /** Zoho tax or tax group for this line. An Indian GST-registered business needs one on every line. */
  taxId?: string;
  /** On an update: the existing line this replaces, so Zoho keeps its other details. */
  lineItemId?: string;
  /** The line's HSN or SAC code. */
  hsnOrSac?: string;
}

export interface CreateDraftInvoiceArgs {
  customerId: string;
  lines: DraftInvoiceLine[];
  /** The line amounts already include tax. */
  isInclusiveTax?: boolean;
  /** Invoice date as YYYY-MM-DD. Defaults to today (Zoho's default). */
  date?: string;
  notes?: string;
  referenceNumber?: string;
}

export interface EmailInvoiceArgs {
  /** Recipients. If omitted, Zoho falls back to the contact's own email. */
  toMailIds?: string[];
  ccMailIds?: string[];
  subject?: string;
  body?: string;
}

/**
 * Search customers by name (Zoho's `contact_name_contains`), narrowed to
 * active contacts that can be billed (customer or both). Returns the raw
 * matches so the caller can disambiguate when more than one comes back.
 */
export async function searchZohoCustomers(
  conn: ZohoConnection,
  name: string,
): Promise<ZohoContact[]> {
  const data = await zohoFetch<{ contacts?: ZohoContact[] }>(conn, "/contacts", {
    query: { contact_name_contains: name, status: "active" },
  });
  const contacts = data.contacts ?? [];
  return contacts.filter((c) => c.contact_type === "customer" || c.contact_type === "both");
}

/**
 * Resolve a single customer by name. Returns the match when there's exactly
 * one, an exact (case-insensitive) name match when several contain the term,
 * or null when there's nothing / still ambiguous — the caller then asks the
 * user to pick rather than guessing which client to bill.
 */
export async function resolveZohoCustomer(
  conn: ZohoConnection,
  name: string,
): Promise<{ customer: ZohoContact | null; matches: ZohoContact[] }> {
  const matches = await searchZohoCustomers(conn, name);
  if (matches.length === 1) return { customer: matches[0], matches };

  const exact = matches.filter(
    (c) => c.contact_name.trim().toLowerCase() === name.trim().toLowerCase(),
  );
  if (exact.length === 1) return { customer: exact[0], matches };

  return { customer: null, matches };
}

/** Create a client (customer contact) in Zoho Books from checked details. */
export async function createZohoCustomer(
  conn: ZohoConnection,
  payload: ZohoContactPayload,
): Promise<ZohoContact> {
  const data = await zohoFetch<{ contact: ZohoContact }>(conn, "/contacts", {
    method: "POST",
    body: payload,
  });
  return data.contact;
}

/** Fetch one client by id. */
export async function getZohoContact(
  conn: ZohoConnection,
  contactId: string,
): Promise<ZohoContact> {
  const data = await zohoFetch<{ contact: ZohoContact }>(conn, `/contacts/${contactId}`);
  return data.contact;
}

/**
 * Create a DRAFT invoice. Deliberately does not send or email anything — the
 * WhatsApp approval step gates that. Currency/tax default from the customer's
 * Zoho profile.
 */
export async function createZohoDraftInvoice(
  conn: ZohoConnection,
  args: CreateDraftInvoiceArgs,
): Promise<ZohoInvoice> {
  const data = await zohoFetch<{ invoice: ZohoInvoice }>(conn, "/invoices", {
    method: "POST",
    body: {
      customer_id: args.customerId,
      date: args.date,
      notes: args.notes,
      reference_number: args.referenceNumber,
      is_inclusive_tax: args.isInclusiveTax,
      line_items: args.lines.map((l) => ({
        name: l.name,
        description: l.description,
        rate: l.rate,
        quantity: l.quantity ?? 1,
        tax_id: l.taxId,
      })),
    },
  });
  return data.invoice;
}

export interface UpdateDraftInvoiceArgs {
  customerId?: string;
  lines?: DraftInvoiceLine[];
  notes?: string;
  referenceNumber?: string;
}

/**
 * Update an existing DRAFT invoice in place (the edit-before-send loop). Only
 * sends the fields provided; tax/total recalculate from the customer's Zoho
 * profile. Returns the refreshed invoice so callers can read the new total.
 */
export async function updateZohoDraftInvoice(
  conn: ZohoConnection,
  invoiceId: string,
  args: UpdateDraftInvoiceArgs,
): Promise<ZohoInvoice> {
  const data = await zohoFetch<{ invoice: ZohoInvoice }>(conn, `/invoices/${invoiceId}`, {
    method: "PUT",
    body: {
      customer_id: args.customerId,
      notes: args.notes,
      reference_number: args.referenceNumber,
      line_items: args.lines?.map((l) => ({
        line_item_id: l.lineItemId,
        name: l.name,
        description: l.description,
        rate: l.rate,
        quantity: l.quantity ?? 1,
        tax_id: l.taxId,
        hsn_or_sac: l.hsnOrSac,
      })),
    },
  });
  return data.invoice;
}

/**
 * List every active billable customer (customer/both), across all pages: the
 * edit dropdown and the duplicate-client check both need the full list.
 */
export async function listZohoCustomers(conn: ZohoConnection): Promise<ZohoContact[]> {
  const contacts = await zohoFetchAll<ZohoContact>(conn, "/contacts", "contacts", {
    query: { status: "active" },
  });
  return contacts.filter((c) => c.contact_type === "customer" || c.contact_type === "both");
}

/** The organisation's tax rates and groups. */
export async function listZohoTaxes(conn: ZohoConnection): Promise<ZohoTax[]> {
  const data = await zohoFetch<{ taxes?: ZohoTax[] }>(conn, "/settings/taxes");
  return data.taxes ?? [];
}

/** The business's own state, from its Zoho organisation profile. */
export async function getZohoOrganisationState(conn: ZohoConnection): Promise<string | undefined> {
  const data = await zohoFetch<{
    organization?: { state?: string; address?: { state?: string } };
  }>(conn, `/organizations/${conn.zohoOrgId}`, { skipOrgId: true });
  return data.organization?.address?.state ?? data.organization?.state;
}

/** Fetch one invoice (e.g. to confirm its status before/after an action). */
export async function getZohoInvoice(
  conn: ZohoConnection,
  invoiceId: string,
): Promise<ZohoInvoice> {
  const data = await zohoFetch<{ invoice: ZohoInvoice }>(conn, `/invoices/${invoiceId}`);
  return data.invoice;
}

/**
 * The invoice's history: edits, emails, and bounces. A bounced email only shows
 * up here, as "Email bounced for invoice sent to …".
 */
export async function listZohoInvoiceComments(
  conn: ZohoConnection,
  invoiceId: string,
): Promise<ZohoInvoiceComment[]> {
  const data = await zohoFetch<{ comments?: ZohoInvoiceComment[] }>(
    conn,
    `/invoices/${invoiceId}/comments`,
  );
  return data.comments ?? [];
}

/** Download the invoice as a PDF (bytes) to forward on WhatsApp for approval. */
export async function getZohoInvoicePdf(conn: ZohoConnection, invoiceId: string): Promise<Buffer> {
  return zohoFetchBinary(conn, `/invoices/${invoiceId}`, { query: { accept: "pdf" } });
}

/**
 * Email the invoice to the client. Zoho attaches the PDF and marks the invoice
 * `sent`. With no `toMailIds`, Zoho uses the contact's stored email.
 */
export async function emailZohoInvoice(
  conn: ZohoConnection,
  invoiceId: string,
  args: EmailInvoiceArgs = {},
): Promise<void> {
  await zohoFetch(conn, `/invoices/${invoiceId}/email`, {
    method: "POST",
    body: {
      to_mail_ids: args.toMailIds,
      cc_mail_ids: args.ccMailIds,
      subject: args.subject,
      body: args.body,
    },
  });
}

/** Void a draft invoice (the rejection path), so cancelled drafts don't linger. */
export async function voidZohoInvoice(conn: ZohoConnection, invoiceId: string): Promise<void> {
  await zohoFetch(conn, `/invoices/${invoiceId}/status/void`, { method: "POST" });
}
