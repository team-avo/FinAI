import { and, asc, eq, inArray } from "drizzle-orm";
import { executeApproval, parseInvoiceSendPayload } from "@/lib/approvals/execute";
import { notifiedTo, resolveBillApprovalById } from "@/lib/bills/decide";
import { parseBillPayload } from "@/lib/bills/record";
import { db } from "@/lib/db/client";
import { approvalQueue, bankSyncState } from "@/lib/db/schema";
import { rupees } from "@/lib/settings/approval-limit";
import { logActivity } from "@/lib/trpc/routers/activity";
import { sendApprovalButtons, sendTextMessage } from "@/lib/whatsapp/client";
import { resolveInvoiceApprovalById } from "@/lib/whatsapp/invoice-approval";
import { normalizePhone } from "@/lib/whatsapp/invoice-sender";

/**
 * What needs a WhatsApp number's input, and "Review now": going through it one
 * item at a time with Approve / Reject / Skip. Invoice drafts come first, then
 * bills and expenses, oldest first. Only items this number may answer are
 * listed, so the daily summary's counts match what Review now shows.
 */

type ApprovalRow = typeof approvalQueue.$inferSelect;

/** The quick-reply payload on the daily summary's Review now button. */
export const REVIEW_START = "summary_review";
const REVIEW_PREFIX = "rv:";

export type ReviewAction = "approve" | "reject" | "skip";

/** Read a tapped Review now button, or an Approve / Reject / Skip on a review card. */
export function parseReviewId(
  id: string,
): { start: true } | { action: ReviewAction; approvalId: string } | null {
  if (id === REVIEW_START) return { start: true };
  const m = id.match(/^rv:([ars]):(.+)$/);
  if (!m) return null;
  const action = m[1] === "a" ? "approve" : m[1] === "r" ? "reject" : "skip";
  return { action, approvalId: m[2] };
}

const reviewId = (action: ReviewAction, approvalId: string) =>
  `${REVIEW_PREFIX}${action[0]}:${approvalId}`;

export type ReviewKind = "invoice" | "bill";

export interface ReviewItem {
  row: ApprovalRow;
  kind: ReviewKind;
  /** The client or supplier, when known. */
  name: string | null;
  total: number;
  /** One short line under the name. */
  detail: string | null;
  /** For the card's title. */
  label: "Invoice draft" | "Bill" | "Expense";
}

const num = (v: unknown): number => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : Number.NaN;
  return Number.isFinite(n) ? n : 0;
};

/** Describe a pending approval for the summary and review, or null if this number can't answer it. */
export function toReviewItem(row: ApprovalRow, from: string): ReviewItem | null {
  try {
    if (row.type === "invoice_send") {
      const p = parseInvoiceSendPayload(row);
      // Only the number the draft was sent to may answer it (see invoice-approval.ts).
      if (p.whatsappTo && normalizePhone(p.whatsappTo) !== normalizePhone(from)) return null;
      return {
        row,
        kind: "invoice",
        label: "Invoice draft",
        name: p.customerName?.trim() || null,
        total: num(p.total ?? p.amount),
        detail: [p.invoiceNumber, p.description].filter(Boolean).join(" · ") || null,
      };
    }
    if (row.type === "bill_record") {
      if (!notifiedTo(row, from)) return null;
      const inv = parseBillPayload(row).invoice;
      return {
        row,
        kind: "bill",
        label: "Bill",
        name: inv.vendorName?.trim() || null,
        total: num(inv.total),
        detail: inv.invoiceNumber ? `Invoice ${inv.invoiceNumber}` : null,
      };
    }
    if (row.type === "expense_record") {
      const p = row.payload as Record<string, unknown>;
      const total =
        p.totalAmount != null
          ? num(p.totalAmount)
          : num(p.amount) + num(p.cgst) + num(p.sgst) + num(p.igst);
      return {
        row,
        kind: "bill",
        label: "Expense",
        name: typeof p.vendorName === "string" && p.vendorName.trim() ? p.vendorName.trim() : null,
        total,
        detail: typeof p.categoryDescription === "string" ? p.categoryDescription : null,
      };
    }
  } catch {
    // A malformed row can't be answered from WhatsApp; the web app shows it.
  }
  return null;
}

/** Everything waiting for this number's yes, in review order. */
export async function pendingForNumber(orgId: string, from: string): Promise<ReviewItem[]> {
  const rows = await db
    .select()
    .from(approvalQueue)
    .where(
      and(
        eq(approvalQueue.orgId, orgId),
        eq(approvalQueue.status, "pending"),
        inArray(approvalQueue.type, ["invoice_send", "bill_record", "expense_record"]),
      ),
    )
    .orderBy(asc(approvalQueue.createdAt))
    .limit(200);
  const items = rows.map((r) => toReviewItem(r, from)).filter((i) => i !== null);
  return [...items.filter((i) => i.kind === "invoice"), ...items.filter((i) => i.kind === "bill")];
}

/** Bank statement lines waiting to be categorised in Zoho, as of the last sync. */
export async function bankLinesToCategorise(orgId: string): Promise<number> {
  const [state] = await db
    .select({ balances: bankSyncState.balances })
    .from(bankSyncState)
    .where(eq(bankSyncState.orgId, orgId))
    .limit(1);
  return (state?.balances ?? []).reduce((sum, b) => sum + (b.uncategorized ?? 0), 0);
}

/** The text of one review card. Exported for tests. */
export function reviewCardText(item: ReviewItem, position: number, count: number): string {
  const name = item.name ?? (item.kind === "invoice" ? "A client" : "A supplier");
  const amount = item.kind === "invoice" ? `${rupees(item.total)} incl. GST` : rupees(item.total);
  return [
    `${position} of ${count} · ${item.label}`,
    `*${name}*, ${amount}`,
    ...(item.detail ? [item.detail] : []),
  ].join("\n");
}

async function sendCard(from: string, items: ReviewItem[], index: number) {
  const item = items[index];
  await sendApprovalButtons({
    to: from,
    body: reviewCardText(item, index + 1, items.length),
    buttons: [
      { id: reviewId("approve", item.row.id), title: "Approve" },
      { id: reviewId("reject", item.row.id), title: "Reject" },
      { id: reviewId("skip", item.row.id), title: "Skip" },
    ],
  });
}

async function finish(orgId: string, from: string, reviewed: boolean) {
  const bank = await bankLinesToCategorise(orgId);
  const lead = reviewed
    ? "That's everything waiting for your yes."
    : "Nothing is waiting for your yes right now.";
  const text = bank
    ? `${lead} You also have ${bank} bank ${bank === 1 ? "transaction" : "transactions"} to categorise. Reply CATEGORISE and I'll suggest a category for each.`
    : lead;
  await sendTextMessage({ to: from, text });
}

/** Review now: the first item waiting for this number. */
export async function startReview(orgId: string, from: string): Promise<void> {
  const items = await pendingForNumber(orgId, from);
  if (!items.length) {
    await finish(orgId, from, false);
    return;
  }
  await sendCard(from, items, 0);
}

/** Approve or reject a pending expense captured from a bill photo or chat. */
async function decideExpense(row: ApprovalRow, action: "approve" | "reject"): Promise<string> {
  const item = toReviewItem(row, "");
  const what = `the ${rupees(item?.total ?? 0)} expense${item?.name ? ` from ${item.name}` : ""}`;
  const [claimed] = await db
    .update(approvalQueue)
    .set({ status: action === "approve" ? "approved" : "rejected", reviewedAt: new Date() })
    .where(
      and(
        eq(approvalQueue.id, row.id),
        eq(approvalQueue.orgId, row.orgId),
        eq(approvalQueue.status, "pending"),
      ),
    )
    .returning();
  if (!claimed) return `${what[0].toUpperCase()}${what.slice(1)} was already handled.`;
  if (action === "reject") {
    logActivity({
      orgId: row.orgId,
      actor: "ai_whatsapp",
      action: "approval:rejected",
      entityType: "approval",
      entityRef: row.id,
      success: false,
    }).catch(() => {});
    return `❌ Discarded ${what}. Nothing was recorded.`;
  }
  try {
    await executeApproval(claimed);
    logActivity({
      orgId: row.orgId,
      actor: "ai_whatsapp",
      action: "approval:approved",
      entityType: "approval",
      entityRef: row.id,
    }).catch(() => {});
    return `✅ Recorded ${what}.`;
  } catch (err) {
    await db
      .update(approvalQueue)
      .set({ status: "pending", reviewedAt: null })
      .where(eq(approvalQueue.id, row.id));
    console.error("[review] recording an expense failed:", err);
    return `I couldn't record ${what} just now. Please try again in a moment.`;
  }
}

async function decide(
  orgId: string,
  from: string,
  row: ApprovalRow,
  action: "approve" | "reject",
): Promise<string> {
  if (row.type === "invoice_send") {
    return resolveInvoiceApprovalById({ orgId, approvalId: row.id, action, from });
  }
  if (row.type === "bill_record") {
    return resolveBillApprovalById({ orgId, approvalId: row.id, action, from });
  }
  return decideExpense(row, action);
}

/**
 * Approve / Reject / Skip on a review card: act on it, then show the next item
 * that was after it, or wrap up.
 */
export async function reviewAction(args: {
  orgId: string;
  from: string;
  action: ReviewAction;
  approvalId: string;
}): Promise<void> {
  const before = await pendingForNumber(args.orgId, args.from);
  const index = before.findIndex((i) => i.row.id === args.approvalId);
  if (index === -1) {
    await sendTextMessage({ to: args.from, text: "That one was already handled." });
    if (before.length) await sendCard(args.from, before, 0);
    else await finish(args.orgId, args.from, true);
    return;
  }
  if (args.action !== "skip") {
    const answer = await decide(args.orgId, args.from, before[index].row, args.action);
    await sendTextMessage({ to: args.from, text: answer });
  }

  // The items after this one that are still waiting.
  const after = await pendingForNumber(args.orgId, args.from);
  const waiting = new Set(after.map((i) => i.row.id));
  const next = before.slice(index + 1).find((i) => waiting.has(i.row.id));
  if (!next) {
    await finish(args.orgId, args.from, true);
    return;
  }
  await sendCard(
    args.from,
    after,
    after.findIndex((i) => i.row.id === next.row.id),
  );
}
