import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { approvalQueue, type ZohoConnection } from "@/lib/db/schema";
import { getFreshConnection } from "@/lib/zoho/auth";
import { ZohoApiError } from "@/lib/zoho/client";
import { emailZohoInvoice, getZohoInvoice, listZohoCustomers } from "@/lib/zoho/invoices";
import type { ZohoInvoice } from "@/lib/zoho/types";
import type { InvoiceSendPayload } from "./execute";

/** An invoice wasn't sent, with a message that is safe and useful to show the user. */
export class InvoiceSendError extends Error {
  override name = "InvoiceSendError";
}

export interface InvoiceSendResult {
  zohoInvoiceId: string;
  invoiceNumber: string;
  /** True when this approval is what emailed the client. */
  emailed: boolean;
  /** True when Zoho already showed it as sent, so nothing was emailed now. */
  alreadySent: boolean;
}

// Every Zoho status that only exists after an invoice has gone out. Anything
// else ("draft", or Zoho's own approval states) has not reached the client.
const SENT_STATUSES = new Set(["sent", "viewed", "overdue", "unpaid", "partially_paid", "paid"]);

export function isAlreadySent(invoice: Pick<ZohoInvoice, "status" | "is_emailed">): boolean {
  return invoice.is_emailed === true || SENT_STATUSES.has(invoice.status);
}

/**
 * Does the live Zoho invoice differ from what the user reviewed? Catches a draft
 * edited inside Zoho, and an edit that reached Zoho but was never saved here —
 * where the stored email would belong to the previous client.
 */
export function differsFromReviewed(payload: InvoiceSendPayload, live: ZohoInvoice): boolean {
  const customerDiffers = payload.customerId
    ? live.customer_id !== payload.customerId
    : !!payload.customerName && live.customer_name !== payload.customerName;
  if (customerDiffers) return true;

  if (payload.total === null || payload.total === undefined) return false;
  return Math.abs(Number(payload.total) - live.total) >= 0.01;
}

/** Rewrite the stored approval from the live invoice so the card shows the truth. */
async function refreshPayloadFromZoho(
  approvalId: string,
  payload: InvoiceSendPayload,
  conn: ZohoConnection,
  live: ZohoInvoice,
): Promise<void> {
  const contacts = await listZohoCustomers(conn);
  const contact = contacts.find((c) => c.contact_id === live.customer_id);
  const onlyLine = live.line_items?.length === 1 ? live.line_items[0] : undefined;

  const refreshed: InvoiceSendPayload = {
    ...payload,
    customerId: live.customer_id,
    customerName: live.customer_name,
    customerEmail: contact?.email || null,
    description: onlyLine?.name ?? onlyLine?.description ?? payload.description,
    amount: onlyLine?.rate !== undefined ? onlyLine.rate * (onlyLine.quantity ?? 1) : undefined,
    total: live.total,
    lastEditedAt: new Date().toISOString(),
  };
  await db
    .update(approvalQueue)
    .set({ payload: refreshed as never })
    .where(eq(approvalQueue.id, approvalId));
}

/**
 * Email an approved invoice to the client, at most once.
 *
 * Zoho is the source of truth for whether it already went out, so it is checked
 * before sending (sent from Zoho, or by an earlier attempt whose reply was lost)
 * and again if the send call fails. Callers claim the approval first and put it
 * back to pending when this throws.
 */
export async function sendApprovedInvoice(
  approvalId: string,
  payload: InvoiceSendPayload,
): Promise<InvoiceSendResult> {
  const { zohoInvoiceId, invoiceNumber } = payload;
  const sent = { zohoInvoiceId, invoiceNumber, emailed: true, alreadySent: false };

  const conn = await getFreshConnection(payload.zohoConnectionId);
  const live = await getZohoInvoice(conn, zohoInvoiceId);

  if (isAlreadySent(live)) return { ...sent, emailed: false, alreadySent: true };
  if (live.status === "void") {
    throw new InvoiceSendError(
      `${invoiceNumber} wasn't sent because it was voided in Zoho. Reject it here and draft a new one.`,
    );
  }
  if (differsFromReviewed(payload, live)) {
    await refreshPayloadFromZoho(approvalId, payload, conn, live);
    throw new InvoiceSendError(
      `${invoiceNumber} wasn't sent because it no longer matches what you reviewed. It's now updated from Zoho. Check the PDF, then approve again.`,
    );
  }

  // The address may have been added in Zoho after the invoice was drafted.
  const email =
    payload.customerEmail ||
    (await listZohoCustomers(conn)).find((c) => c.contact_id === live.customer_id)?.email;
  if (!email) {
    throw new InvoiceSendError(
      `${invoiceNumber} wasn't sent because ${live.customer_name} has no email address in Zoho. Add one there, then approve again.`,
    );
  }

  try {
    await emailZohoInvoice(conn, zohoInvoiceId, { toMailIds: [email] });
  } catch (err) {
    // A failed call doesn't prove nothing went out: Zoho can send the email and
    // then time out. Only report a failure if Zoho doesn't show it as sent.
    const after = await getZohoInvoice(conn, zohoInvoiceId).catch(() => null);
    if (after && isAlreadySent(after)) return sent;

    const reason = err instanceof ZohoApiError && err.reason ? ` Zoho said: "${err.reason}".` : "";
    throw new InvoiceSendError(
      after
        ? `${invoiceNumber} wasn't sent.${reason} It's still a draft, so you can approve it again.`
        : `Zoho didn't confirm whether ${invoiceNumber} was sent.${reason} Approve again in a moment. pency.ai checks with Zoho first, so it won't be emailed twice.`,
      { cause: err },
    );
  }
  return sent;
}
