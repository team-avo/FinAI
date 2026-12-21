import { and, desc, eq, gt, isNull, ne } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  organizations,
  signupRequests,
  users,
  type WhatsAppJoinCode,
  whatsappInboundMessages,
  whatsappJoinCodes,
  whatsappLinks,
} from "@/lib/db/schema";
import { generateJoinCode, JOIN_CODE_TTL_MS, toE164 } from "./join-code";

/**
 * Which company a WhatsApp sender belongs to, and how numbers get linked.
 *
 * FinAI has one shared WhatsApp number. Every incoming message is routed by
 * the sender's number through whatsapp_links; a number with no link reaches
 * no org, no agent and no tool. A number is linked by sending the one-time
 * joining code from Settings, which proves the sender owns it.
 */

export interface WhatsAppSender {
  /** E.164. */
  phone: string;
  orgId: string;
  orgName: string;
  userId: string | null;
  canInvoice: boolean;
}

/** The org a sender's number is linked to, or null for an unknown number. */
export async function resolveSender(from: string): Promise<WhatsAppSender | null> {
  const phone = toE164(from);
  if (!phone) return null;
  const [row] = await db
    .select({
      orgId: whatsappLinks.orgId,
      orgName: organizations.name,
      userId: whatsappLinks.userId,
      canInvoice: whatsappLinks.canInvoice,
    })
    .from(whatsappLinks)
    .innerJoin(organizations, eq(organizations.id, whatsappLinks.orgId))
    .where(eq(whatsappLinks.phone, phone))
    .limit(1);
  return row ? { phone, ...row } : null;
}

/** Make a one-time code that links the number that sends it to `orgId`. */
export async function createJoinCode(args: {
  orgId: string;
  createdBy: string | null;
  /** The member the code is for, when known. */
  userId?: string | null;
  canInvoice: boolean;
  now?: Date;
}): Promise<WhatsAppJoinCode> {
  const now = args.now ?? new Date();
  // A clash with an earlier code is very unlikely; try a fresh code if it happens.
  for (let attempt = 0; attempt < 5; attempt++) {
    const [row] = await db
      .insert(whatsappJoinCodes)
      .values({
        code: generateJoinCode(),
        orgId: args.orgId,
        userId: args.userId ?? null,
        canInvoice: args.canInvoice,
        createdBy: args.createdBy,
        createdAt: now,
        expiresAt: new Date(now.getTime() + JOIN_CODE_TTL_MS),
      })
      .onConflictDoNothing({ target: whatsappJoinCodes.code })
      .returning();
    if (row) return row;
  }
  throw new Error("Couldn't create a unique WhatsApp join code");
}

export type RedeemResult =
  | {
      ok: true;
      orgId: string;
      orgName: string;
      /** The FinAI member the number is now linked to, when known. */
      name: string | null;
      /** The plan the company signed up for (basic, pro or exclusive), when known. */
      plan: string | null;
      canInvoice: boolean;
      relinked: boolean;
    }
  | { ok: false; reason: "invalid" | "expired" | "used" | "bad_number" }
  | { ok: false; reason: "linked_elsewhere"; orgName: string };

/** Thrown inside the transaction to undo the code's use. */
class LinkedElsewhere extends Error {
  constructor(readonly orgName: string) {
    super("number is linked to another org");
  }
}

/**
 * Use a join code from `from`: link that number to the code's org with the
 * code's access. The code is spent in the same transaction, so it works once
 * even if two phones send it at the same moment.
 *
 * A number already linked to the same org takes the new code's access (how an
 * owner changes it). A number linked to another org is refused and the code
 * stays unused: a number belongs to one company at a time.
 */
export async function redeemJoinCode(
  from: string,
  code: string,
  now: Date = new Date(),
): Promise<RedeemResult> {
  const phone = toE164(from);
  if (!phone) return { ok: false, reason: "bad_number" };

  try {
    return await db.transaction(async (tx): Promise<RedeemResult> => {
      const [claimed] = await tx
        .update(whatsappJoinCodes)
        .set({ usedAt: now, usedByPhone: phone })
        .where(
          and(
            eq(whatsappJoinCodes.code, code),
            isNull(whatsappJoinCodes.usedAt),
            gt(whatsappJoinCodes.expiresAt, now),
          ),
        )
        .returning();

      if (!claimed) {
        const [found] = await tx
          .select({ usedAt: whatsappJoinCodes.usedAt })
          .from(whatsappJoinCodes)
          .where(eq(whatsappJoinCodes.code, code))
          .limit(1);
        if (!found) return { ok: false, reason: "invalid" };
        return { ok: false, reason: found.usedAt ? "used" : "expired" };
      }

      const [existing] = await tx
        .select({ orgId: whatsappLinks.orgId, userId: whatsappLinks.userId })
        .from(whatsappLinks)
        .where(eq(whatsappLinks.phone, phone))
        .limit(1);

      const link = {
        orgId: claimed.orgId,
        userId: claimed.userId ?? existing?.userId ?? null,
        canInvoice: claimed.canInvoice,
        linkedAt: now,
        linkedBy: claimed.createdBy,
      };
      // The `where` keeps a link to another org untouched, including one made
      // by a concurrent JOIN after the read above.
      const [saved] = await tx
        .insert(whatsappLinks)
        .values({ phone, ...link })
        .onConflictDoUpdate({
          target: whatsappLinks.phone,
          set: link,
          where: eq(whatsappLinks.orgId, claimed.orgId),
        })
        .returning({ id: whatsappLinks.id });

      if (!saved) {
        const [other] = await tx
          .select({ name: organizations.name })
          .from(whatsappLinks)
          .innerJoin(organizations, eq(organizations.id, whatsappLinks.orgId))
          .where(eq(whatsappLinks.phone, phone))
          .limit(1);
        throw new LinkedElsewhere(other?.name ?? "another company");
      }

      const [org] = await tx
        .select({ name: organizations.name })
        .from(organizations)
        .where(eq(organizations.id, claimed.orgId))
        .limit(1);
      const [person] = link.userId
        ? await tx
            .select({ name: users.name })
            .from(users)
            .where(eq(users.id, link.userId))
            .limit(1)
        : [];
      // The plan is on the sign-up that created the company, when there was one.
      const [signup] = await tx
        .select({ plan: signupRequests.plan })
        .from(signupRequests)
        .where(eq(signupRequests.orgId, claimed.orgId))
        .orderBy(desc(signupRequests.createdAt))
        .limit(1);
      return {
        ok: true,
        orgId: claimed.orgId,
        orgName: org?.name ?? "your company",
        name: person?.name ?? null,
        plan: signup?.plan ?? null,
        canInvoice: claimed.canInvoice,
        relinked: existing?.orgId === claimed.orgId,
      };
    });
  } catch (err) {
    if (err instanceof LinkedElsewhere) {
      return { ok: false, reason: "linked_elsewhere", orgName: err.orgName };
    }
    throw err;
  }
}

/**
 * Has this number sent FinAI anything else in the last day? An unknown number
 * gets the "not linked" reply only for its first message in a day, so an
 * auto-responder on the other end can't keep a conversation going with FinAI.
 */
export async function hasWrittenInLastDay(
  from: string,
  messageId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const [earlier] = await db
    .select({ id: whatsappInboundMessages.id })
    .from(whatsappInboundMessages)
    .where(
      and(
        eq(whatsappInboundMessages.fromNumber, from),
        gt(whatsappInboundMessages.receivedAt, since),
        ne(whatsappInboundMessages.id, messageId),
      ),
    )
    .limit(1);
  return Boolean(earlier);
}

export interface LinkNumbersReport {
  linked: string[];
  updated: string[];
  skipped: { input: string; reason: "invalid" | "linked_elsewhere" }[];
}

/**
 * Link numbers to an org directly, without a join code. For the one-off move
 * of the old WHATSAPP_INVOICE_SENDERS allow-list (scripts/link-whatsapp-senders.ts).
 * Safe to run again: a number already linked to `orgId` is updated, and one
 * linked to another org is left alone and reported.
 */
export async function linkNumbersToOrg(args: {
  orgId: string;
  numbers: string[];
  canInvoice: boolean;
  linkedBy: string;
}): Promise<LinkNumbersReport> {
  const report: LinkNumbersReport = { linked: [], updated: [], skipped: [] };
  for (const input of args.numbers) {
    const phone = toE164(input);
    if (!phone) {
      report.skipped.push({ input, reason: "invalid" });
      continue;
    }
    const [existing] = await db
      .select({ orgId: whatsappLinks.orgId })
      .from(whatsappLinks)
      .where(eq(whatsappLinks.phone, phone))
      .limit(1);
    if (existing && existing.orgId !== args.orgId) {
      report.skipped.push({ input, reason: "linked_elsewhere" });
      continue;
    }
    if (existing) {
      await db
        .update(whatsappLinks)
        .set({ canInvoice: args.canInvoice })
        .where(eq(whatsappLinks.phone, phone));
      report.updated.push(phone);
    } else {
      await db.insert(whatsappLinks).values({
        phone,
        orgId: args.orgId,
        canInvoice: args.canInvoice,
        linkedBy: args.linkedBy,
      });
      report.linked.push(phone);
    }
  }
  return report;
}
