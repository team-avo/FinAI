import { and, desc, eq } from "drizzle-orm";
import {
  executeApproval,
  parseInvoiceSendPayload,
  voidApprovalInvoice,
} from "@/lib/approvals/execute";
import { InvoiceSendError, type InvoiceSendResult } from "@/lib/approvals/send-invoice";
import { db } from "@/lib/db/client";
import { approvalQueue } from "@/lib/db/schema";
import { logActivity } from "@/lib/trpc/routers/activity";
import { normalizePhone } from "./invoice-sender";

// Re-exported so the webhook can import the decision parser from here; the
// pure implementation lives in ./invoice-sender (IO-free, tested).
export { parseDecisionText } from "./invoice-sender";

// Every lookup here is scoped to the sender's org (resolved from their number
// by ./sender-links), so a number can only ever act on its own company's queue.

/** Atomically claim a pending row for a terminal status; null if already handled. */
async function claim(orgId: string, approvalId: string, status: "approved" | "rejected") {
  const [claimed] = await db
    .update(approvalQueue)
    .set({ status, reviewedAt: new Date() })
    .where(
      and(
        eq(approvalQueue.id, approvalId),
        eq(approvalQueue.orgId, orgId),
        eq(approvalQueue.status, "pending"),
      ),
    )
    .returning();
  return claimed ?? null;
}

async function approve(row: typeof approvalQueue.$inferSelect): Promise<string> {
  const p = parseInvoiceSendPayload(row);
  const orgId = row.orgId;

  // Claim first so a double-tap can't email twice; roll back if the send fails.
  const claimed = await claim(orgId, row.id, "approved");
  if (!claimed) return `Invoice ${p.invoiceNumber} was already handled.`;

  let result: InvoiceSendResult;
  try {
    result = (await executeApproval(claimed)) as InvoiceSendResult;
  } catch (err) {
    await db
      .update(approvalQueue)
      .set({ status: "pending", reviewedAt: null })
      .where(eq(approvalQueue.id, row.id));
    logActivity({
      orgId,
      actor: "ai_whatsapp",
      action: "approval:post_failed",
      entityType: "approval",
      entityRef: row.id,
      output: { error: err instanceof Error ? err.message : String(err) },
      success: false,
    }).catch(() => {});
    if (err instanceof InvoiceSendError) return err.message;
    return "I couldn't email the invoice just now — please try tapping Approve again in a moment.";
  }

  logActivity({
    orgId,
    actor: "ai_whatsapp",
    action: "approval:approved",
    entityType: "approval",
    entityRef: row.id,
    output: { zohoInvoiceId: p.zohoInvoiceId, invoiceNumber: p.invoiceNumber },
  }).catch(() => {});

  if (result.alreadySent) {
    return `${p.invoiceNumber} was already marked as sent in Zoho, so I didn't email it again.`;
  }
  const who = p.customerName ? ` to ${p.customerName}` : "";
  return `✅ Sent ${p.invoiceNumber}${who} and marked it sent in Zoho.`;
}

async function reject(row: typeof approvalQueue.$inferSelect): Promise<string> {
  const p = parseInvoiceSendPayload(row);
  const orgId = row.orgId;

  const claimed = await claim(orgId, row.id, "rejected");
  if (!claimed) return `Invoice ${p.invoiceNumber} was already handled.`;

  // Void the draft (best-effort — the rejection stands regardless).
  await voidApprovalInvoice(claimed).catch((err) => {
    logActivity({
      orgId,
      actor: "ai_whatsapp",
      action: "approval:void_failed",
      entityType: "approval",
      entityRef: row.id,
      output: { error: err instanceof Error ? err.message : String(err) },
      success: false,
    }).catch(() => {});
  });

  logActivity({
    orgId,
    actor: "ai_whatsapp",
    action: "approval:rejected",
    entityType: "approval",
    entityRef: row.id,
    output: { zohoInvoiceId: p.zohoInvoiceId, invoiceNumber: p.invoiceNumber },
    success: false,
  }).catch(() => {});

  return `❌ Cancelled ${p.invoiceNumber}. The draft has been voided in Zoho.`;
}

/** Load a pending invoice_send row, enforcing it was sent to this number. */
async function loadForSender(
  orgId: string,
  approvalId: string,
  from: string,
): Promise<typeof approvalQueue.$inferSelect | { error: string }> {
  const [row] = await db
    .select()
    .from(approvalQueue)
    .where(and(eq(approvalQueue.id, approvalId), eq(approvalQueue.orgId, orgId)));

  if (!row || row.type !== "invoice_send") {
    return { error: "That invoice request is no longer available." };
  }

  // Only the number the draft was sent to may action it.
  try {
    const p = parseInvoiceSendPayload(row);
    if (p.whatsappTo && normalizePhone(p.whatsappTo) !== normalizePhone(from)) {
      return { error: "This invoice was sent to someone else for approval." };
    }
  } catch {
    return { error: "That invoice request looks malformed — please create it again." };
  }

  return row;
}

/**
 * Resolve an approval from a tapped button id (`inv_approve:<id>` /
 * `inv_reject:<id>`). Returns the reply text to send back on WhatsApp.
 */
export async function resolveInvoiceApprovalById(args: {
  /** The sender's org; an approval from any other org is "no longer available". */
  orgId: string;
  approvalId: string;
  action: "approve" | "reject";
  from: string;
}): Promise<string> {
  const loaded = await loadForSender(args.orgId, args.approvalId, args.from);
  if ("error" in loaded) return loaded.error;
  return args.action === "approve" ? approve(loaded) : reject(loaded);
}

/**
 * YES/NO text fallback: resolve the sender's most recent pending invoice.
 * Returns the reply text, or null when there's nothing pending (so the caller
 * lets the message fall through to the normal agent).
 */
export async function resolvePendingInvoiceByText(args: {
  /** The sender's org; only its pending invoices are considered. */
  orgId: string;
  from: string;
  action: "approve" | "reject";
}): Promise<string | null> {
  const mine = await findPendingInvoiceForSender(args.orgId, args.from);
  if (!mine) return null; // nothing pending for this sender — fall through to agent
  return resolveInvoiceRow(mine, args.action);
}

/** Approve or reject a pending invoice_send row already checked against the sender. */
export function resolveInvoiceRow(
  row: typeof approvalQueue.$inferSelect,
  action: "approve" | "reject",
): Promise<string> {
  return action === "approve" ? approve(row) : reject(row);
}

/** The sender's most recent pending invoice, or null. */
export async function findPendingInvoiceForSender(
  orgId: string,
  from: string,
): Promise<typeof approvalQueue.$inferSelect | null> {
  const args = { orgId, from };
  const rows = await db
    .select()
    .from(approvalQueue)
    .where(
      and(
        eq(approvalQueue.orgId, args.orgId),
        eq(approvalQueue.type, "invoice_send"),
        eq(approvalQueue.status, "pending"),
      ),
    )
    .orderBy(desc(approvalQueue.createdAt))
    .limit(10);

  const fromDigits = normalizePhone(args.from);
  return (
    rows.find((r) => {
      try {
        const p = parseInvoiceSendPayload(r);
        return p.whatsappTo != null && normalizePhone(p.whatsappTo) === fromDigits;
      } catch {
        return false;
      }
    }) ?? null
  );
}
