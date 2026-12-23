import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { organizations } from "@/lib/db/schema";
import { formatINR } from "@/lib/utils";

/**
 * Each company's expense approval limit. A bill or expense that totals less
 * than the limit is recorded without asking; the limit or more waits for a
 * yes. A limit of 0 means every bill waits. Client (sales) invoices always wait
 * for a yes, whatever the limit.
 */

/** Used until the company picks a limit. */
export const DEFAULT_APPROVAL_LIMIT = 5000;

/** The limits offered as choices in WhatsApp. Any other amount can be typed. */
export const LIMIT_CHOICES = [5000, 15000, 50000] as const;

/** The highest limit FinAI accepts, so a typo can't switch approvals off. */
export const MAX_APPROVAL_LIMIT = 10_000_000;

/** Does a bill or expense of this total need someone's yes? */
export function needsApproval(total: number | null | undefined, limit: number): boolean {
  if (total == null || !Number.isFinite(total)) return true;
  return limit <= 0 || total >= limit;
}

/** "₹5,000", without paise. */
export function rupees(amount: number): string {
  return formatINR(Math.round(amount)).replace(/\.00$/, "");
}

/** One line saying what the limit does, for the settings message. */
export function describeLimit(limit: number): string {
  if (limit <= 0) return "Every bill waits for your yes before it's added.";
  return `Bills under ${rupees(limit)} are added without asking. ${rupees(limit)} or more waits for your yes.`;
}

/** Short form, for buttons and confirmations: "₹15,000" or "every bill". */
export function limitLabel(limit: number): string {
  return limit <= 0 ? "every bill" : rupees(limit);
}

/**
 * Read an amount someone typed for the limit: "15000", "₹15,000", "15k",
 * "1.5 lakh", or "all" / "every" / "0" for approving every bill. Null if it
 * isn't an amount FinAI can use.
 */
export function parseLimit(text: string): number | null {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/^(rs\.?|inr|₹)\s*/, "")
    .replace(/\s+/g, " ");
  if (/^(all|every( bill| expense)?|everything|always|0)$/.test(t)) return 0;
  const m = t.match(/^(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|l|lac|lakh|lakhs)?$/);
  if (!m) return null;
  const base = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(base)) return null;
  const unit = m[2];
  const amount = unit === "k" || unit === "thousand" ? base * 1000 : unit ? base * 100_000 : base;
  const rounded = Math.round(amount);
  if (rounded < 0 || rounded > MAX_APPROVAL_LIMIT) return null;
  return rounded;
}

/** The company's limit, or the default if it hasn't picked one. */
export async function getApprovalLimit(orgId: string): Promise<number> {
  const [row] = await db
    .select({ limit: organizations.approvalLimit })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  return row?.limit ?? DEFAULT_APPROVAL_LIMIT;
}

export async function setApprovalLimit(orgId: string, limit: number): Promise<void> {
  if (!Number.isInteger(limit) || limit < 0 || limit > MAX_APPROVAL_LIMIT) {
    throw new Error(`Approval limit out of range: ${limit}`);
  }
  await db
    .update(organizations)
    .set({ approvalLimit: limit, updatedAt: new Date() })
    .where(eq(organizations.id, orgId));
}
