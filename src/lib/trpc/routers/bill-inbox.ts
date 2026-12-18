import { TRPCError } from "@trpc/server";
import { and, desc, eq, notLike } from "drizzle-orm";
import { z } from "zod";
import { inboxDomain, newInboxLocalPart, normaliseSenderRule } from "@/lib/bills/email";
import { db } from "@/lib/db/client";
import {
  billInboxes,
  billInboxSenders,
  inboundBillEmails,
  memberships,
  organizations,
  users,
} from "@/lib/db/schema";
import type { MemberRole } from "../context";
import { protectedProcedure, router } from "../init";
import { logActivity } from "./activity";

/**
 * Settings → Integrations → Forward invoices by email.
 *
 * Each company gets one address. A vendor invoice forwarded there is read and
 * sent to the company's WhatsApp for a YES before it's added to Zoho Books.
 * Members' own emails may always forward; owners and accountants can allow
 * other addresses, or a whole company domain.
 */

const canManage = (role: MemberRole | null) => role === "owner" || role === "accountant";

function requireManager(role: MemberRole | null) {
  if (!canManage(role)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only owners and accountants can change the bills inbox.",
    });
  }
}

export const billInboxRouter = router({
  status: protectedProcedure.query(async ({ ctx }) => {
    const domain = inboxDomain();
    if (!canManage(ctx.role)) return { canManage: false as const, configured: domain !== null };
    if (!domain) return { canManage: true as const, configured: false as const };

    const [[inbox], rules, members, recent] = await Promise.all([
      db
        .select({ localPart: billInboxes.localPart })
        .from(billInboxes)
        .where(eq(billInboxes.orgId, ctx.orgId))
        .limit(1),
      db
        .select({ id: billInboxSenders.id, pattern: billInboxSenders.pattern })
        .from(billInboxSenders)
        .where(eq(billInboxSenders.orgId, ctx.orgId))
        .orderBy(billInboxSenders.createdAt),
      db
        .select({ email: users.email })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.orgId, ctx.orgId)),
      db
        .select({
          id: inboundBillEmails.id,
          from: inboundBillEmails.fromAddress,
          subject: inboundBillEmails.subject,
          status: inboundBillEmails.status,
          detail: inboundBillEmails.detail,
          receivedAt: inboundBillEmails.receivedAt,
        })
        .from(inboundBillEmails)
        // Gmail finds show on the Gmail card; most of those emails aren't bills.
        .where(
          and(eq(inboundBillEmails.orgId, ctx.orgId), notLike(inboundBillEmails.id, "gmail:%")),
        )
        .orderBy(desc(inboundBillEmails.receivedAt))
        .limit(10),
    ]);

    return {
      canManage: true as const,
      configured: true as const,
      address: inbox ? `${inbox.localPart}@${domain}` : null,
      rules,
      memberEmails: members.map((m) => m.email.toLowerCase()),
      recent,
    };
  }),

  /** Give the company its forwarding address. */
  enable: protectedProcedure.mutation(async ({ ctx }) => {
    requireManager(ctx.role);
    const domain = inboxDomain();
    if (!domain) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Receiving email isn't set up on this deployment (BILL_INBOX_DOMAIN).",
      });
    }
    const [existing] = await db
      .select({ localPart: billInboxes.localPart })
      .from(billInboxes)
      .where(eq(billInboxes.orgId, ctx.orgId))
      .limit(1);
    if (existing) return { address: `${existing.localPart}@${domain}` };

    const [org] = await db
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, ctx.orgId))
      .limit(1);
    // A clash with another company's address is unlikely; try another suffix if so.
    for (let attempt = 0; attempt < 5; attempt++) {
      const [row] = await db
        .insert(billInboxes)
        .values({ orgId: ctx.orgId, localPart: newInboxLocalPart(org?.name ?? "company") })
        .onConflictDoNothing()
        .returning({ localPart: billInboxes.localPart });
      if (row) {
        await logActivity({
          orgId: ctx.orgId,
          actor: `user:${ctx.userId}`,
          action: "bill_inbox:created",
          entityType: "bill_inbox",
          entityRef: row.localPart,
        }).catch(() => {});
        return { address: `${row.localPart}@${domain}` };
      }
      // A concurrent request may have just made this company's address.
      const [mine] = await db
        .select({ localPart: billInboxes.localPart })
        .from(billInboxes)
        .where(eq(billInboxes.orgId, ctx.orgId))
        .limit(1);
      if (mine) return { address: `${mine.localPart}@${domain}` };
    }
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Couldn't create a bills address. Please try again.",
    });
  }),

  addSender: protectedProcedure
    .input(z.object({ sender: z.string().max(320) }))
    .mutation(async ({ ctx, input }) => {
      requireManager(ctx.role);
      const rule = normaliseSenderRule(input.sender);
      if (!rule.ok) throw new TRPCError({ code: "BAD_REQUEST", message: rule.error });
      await db
        .insert(billInboxSenders)
        .values({ orgId: ctx.orgId, pattern: rule.pattern, addedBy: ctx.userId })
        .onConflictDoNothing();
      await logActivity({
        orgId: ctx.orgId,
        actor: `user:${ctx.userId}`,
        action: "bill_inbox:sender_added",
        entityType: "bill_inbox_sender",
        entityRef: rule.pattern,
      }).catch(() => {});
      return { pattern: rule.pattern };
    }),

  removeSender: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      requireManager(ctx.role);
      const [removed] = await db
        .delete(billInboxSenders)
        .where(and(eq(billInboxSenders.id, input.id), eq(billInboxSenders.orgId, ctx.orgId)))
        .returning({ pattern: billInboxSenders.pattern });
      if (!removed)
        throw new TRPCError({ code: "NOT_FOUND", message: "That sender isn't on the list." });
      await logActivity({
        orgId: ctx.orgId,
        actor: `user:${ctx.userId}`,
        action: "bill_inbox:sender_removed",
        entityType: "bill_inbox_sender",
        entityRef: removed.pattern,
      }).catch(() => {});
      return { ok: true };
    }),
});
