import { and, desc, eq } from "drizzle-orm";
import { executeApproval, voidApprovalInvoice } from "@/lib/approvals/execute";
import { db } from "@/lib/db/client";
import { approvalQueue } from "@/lib/db/schema";
import { logActivity } from "@/lib/trpc/routers/activity";
import { formatINR } from "@/lib/utils";
import { toE164 } from "@/lib/whatsapp/join-code";
import { vendorLabel } from "./payload";
import { BillRecordError, type BillRecordResult, parseBillPayload } from "./record";

/**
 * YES / NO on a forwarded invoice from WhatsApp: a tapped button or template
 * quick reply, or a typed "yes". Only numbers the alert went to may answer, and
 * only within the sender's own org.
 */

type ApprovalRow = typeof approvalQueue.$inferSelect;

/** Was this forwarded invoice put to this number? */
export function notifiedTo(row: ApprovalRow, from: string): boolean {
  try {
    const phone = toE164(from);
    return phone !== null && parseBillPayload(row).notifiedNumbers.includes(phone);
  } catch {
    return false;
  }
}

/** The newest pending forwarded invoice this number was asked about, if any. */
export async function findPendingBillForSender(
  orgId: string,
  from: string,
): Promise<ApprovalRow | null> {
  const rows = await db
    .select()
    .from(approvalQueue)
    .where(
      and(
        eq(approvalQueue.orgId, orgId),
        eq(approvalQueue.type, "bill_record"),
        eq(approvalQueue.status, "pending"),
      ),
    )
    .orderBy(desc(approvalQueue.createdAt))
    .limit(10);
  return rows.find((r) => notifiedTo(r, from)) ?? null;
}

async function claim(row: ApprovalRow, status: "approved" | "rejected") {
  const [claimed] = await db
    .update(approvalQueue)
    .set({ status, reviewedAt: new Date() })
    .where(
      and(
        eq(approvalQueue.id, row.id),
        eq(approvalQueue.orgId, row.orgId),
        eq(approvalQueue.status, "pending"),
      ),
    )
    .returning();
  return claimed ?? null;
}

export function recordedText(r: BillRecordResult): string {
  if (r.books) {
    if (r.alreadyExisted) {
      return `${r.vendorName}'s bill ${r.billNumber} is already in pency.ai's books, so I didn't add it again.`;
    }
    const under = r.accountName ? `, under ${r.accountName}` : "";
    const tally = r.books === "tally" ? " It will be in your next TallyPrime import file." : "";
    return `✅ Added bill ${r.billNumber} from ${r.vendorName} for ${formatINR(r.total)} to pency.ai's books${under}.${tally}`;
  }
  if (r.alreadyExisted) {
    return `${r.vendorName}'s bill ${r.billNumber} is already in Zoho Books, so I didn't add it again.`;
  }
  const where = r.accountName ? `, under ${r.accountName}` : "";
  const file = r.attached
    ? " The invoice is attached."
    : " I couldn't attach the invoice file, so add it in Zoho if you need it.";
  return `✅ Added bill ${r.billNumber} from ${r.vendorName} for ${formatINR(r.total)} to Zoho Books${where}.${file}`;
}

/** Answer a pending forwarded invoice; returns the WhatsApp reply. */
export async function decideBill(row: ApprovalRow, action: "approve" | "reject"): Promise<string> {
  const vendor = vendorLabel(parseBillPayload(row).invoice);

  if (action === "reject") {
    const claimed = await claim(row, "rejected");
    if (!claimed) return `The invoice from ${vendor} was already handled.`;
    await voidApprovalInvoice(claimed).catch((err) =>
      console.error("[bills] couldn't clear a discarded invoice:", err),
    );
    logActivity({
      orgId: row.orgId,
      actor: "ai_whatsapp",
      action: "approval:rejected",
      entityType: "approval",
      entityRef: row.id,
      success: false,
    }).catch(() => {});
    return `❌ Discarded the invoice from ${vendor}. Nothing was added to your books.`;
  }

  // Claim first so a double tap can't add the bill twice; undo it if Zoho fails.
  const claimed = await claim(row, "approved");
  if (!claimed) return `The invoice from ${vendor} was already handled.`;
  try {
    const result = (await executeApproval(claimed)) as BillRecordResult;
    logActivity({
      orgId: row.orgId,
      actor: "ai_whatsapp",
      action: "approval:approved",
      entityType: "approval",
      entityRef: row.id,
      output: { zohoBillId: result.billId, billNumber: result.billNumber },
    }).catch(() => {});
    return recordedText(result);
  } catch (err) {
    await db
      .update(approvalQueue)
      .set({ status: "pending", reviewedAt: null })
      .where(eq(approvalQueue.id, row.id));
    logActivity({
      orgId: row.orgId,
      actor: "ai_whatsapp",
      action: "approval:post_failed",
      entityType: "approval",
      entityRef: row.id,
      output: { error: err instanceof Error ? err.message : String(err) },
      success: false,
    }).catch(() => {});
    if (err instanceof BillRecordError) return err.message;
    console.error("[bills] recording a bill failed:", err);
    return "I couldn't add the bill to Zoho Books just now. Please reply YES again in a moment.";
  }
}

/**
 * Record a forwarded invoice that's under the company's approval limit,
 * without asking anyone. Returns null if it couldn't be added (Zoho isn't
 * connected, Zoho refused it, or it was already handled); the row is then left
 * pending, so the caller asks for a yes as usual.
 */
export async function autoRecordBill(
  row: ApprovalRow,
  limit: number,
): Promise<BillRecordResult | null> {
  const claimed = await claim(row, "approved");
  if (!claimed) return null;
  try {
    const result = (await executeApproval(claimed)) as BillRecordResult;
    logActivity({
      orgId: row.orgId,
      actor: "rule:approval_limit",
      action: "approval:auto_approved",
      entityType: "approval",
      entityRef: row.id,
      input: { limit },
      output: { zohoBillId: result.billId, billNumber: result.billNumber },
    }).catch(() => {});
    return result;
  } catch (err) {
    await db
      .update(approvalQueue)
      .set({ status: "pending", reviewedAt: null })
      .where(eq(approvalQueue.id, row.id));
    console.error("[bills] couldn't add a bill under the approval limit:", err);
    logActivity({
      orgId: row.orgId,
      actor: "rule:approval_limit",
      action: "approval:auto_failed",
      entityType: "approval",
      entityRef: row.id,
      output: { error: err instanceof Error ? err.message : String(err) },
      success: false,
    }).catch(() => {});
    return null;
  }
}

/** A tapped "bill_approve:<id>" / "bill_reject:<id>" button. */
export async function resolveBillApprovalById(args: {
  orgId: string;
  approvalId: string;
  action: "approve" | "reject";
  from: string;
}): Promise<string> {
  const [row] = await db
    .select()
    .from(approvalQueue)
    .where(and(eq(approvalQueue.id, args.approvalId), eq(approvalQueue.orgId, args.orgId)))
    .limit(1);
  if (!row || row.type !== "bill_record") return "That invoice is no longer available.";
  if (!notifiedTo(row, args.from)) return "This invoice was sent to someone else to approve.";
  if (row.status !== "pending") {
    return `The invoice from ${vendorLabel(parseBillPayload(row).invoice)} was already handled.`;
  }
  return decideBill(row, args.action);
}
