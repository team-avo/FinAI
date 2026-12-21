import { TRPCError } from "@trpc/server";
import { and, desc, eq } from "drizzle-orm";
import QRCode from "qrcode";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { memberships, organizations, signupRequests, users, whatsappLinks } from "@/lib/db/schema";
import { normalizePhone } from "@/lib/whatsapp/invoice-sender";
import { joinMessage, maskPhone, waJoinLink } from "@/lib/whatsapp/join-code";
import { createJoinCode } from "@/lib/whatsapp/sender-links";
import type { MemberRole } from "../context";
import { protectedProcedure, router } from "../init";
import { logActivity } from "./activity";

/**
 * Settings → Integrations → Connect WhatsApp.
 *
 * Owners and accountants can link their own number with a one-time joining
 * code (a wa.me link and QR code that pre-fill a short message to FinAI's
 * number: who they are, the company's details and plan, and the code) and
 * see the org's linked numbers, masked. Owners can also make a code for a
 * teammate with the access they choose, and remove any number; an accountant
 * can remove only their own. Viewers get nothing here.
 *
 * Full numbers never leave the server: the list shows the last 4 digits.
 */

/** FinAI's WhatsApp number, digits only, or null when it isn't set. */
function finaiNumber(): string | null {
  const digits = normalizePhone(process.env.NEXT_PUBLIC_WHATSAPP_NUMBER ?? "");
  return digits.length >= 8 ? digits : null;
}

const canManage = (role: MemberRole | null) => role === "owner" || role === "accountant";

const createCodeInput = z.discriminatedUnion("for", [
  // The signed-in owner or accountant links their own phone, with full access.
  z.object({ for: z.literal("me") }),
  // An owner makes a code for someone else, with the access they pick.
  z.object({
    for: z.literal("teammate"),
    /** The team member it's for, when they have a FinAI login. */
    userId: z.string().min(1).nullish(),
    canInvoice: z.boolean(),
  }),
]);

export const whatsappRouter = router({
  status: protectedProcedure.query(async ({ ctx }) => {
    const configured = finaiNumber() !== null;
    if (!canManage(ctx.role)) {
      return { canManage: false, isOwner: false, configured, links: [] };
    }
    const rows = await db
      .select({
        id: whatsappLinks.id,
        phone: whatsappLinks.phone,
        canInvoice: whatsappLinks.canInvoice,
        linkedAt: whatsappLinks.linkedAt,
        userId: whatsappLinks.userId,
        userName: users.name,
      })
      .from(whatsappLinks)
      .leftJoin(users, eq(users.id, whatsappLinks.userId))
      .where(eq(whatsappLinks.orgId, ctx.orgId))
      .orderBy(desc(whatsappLinks.linkedAt));
    return {
      canManage: true,
      isOwner: ctx.role === "owner",
      configured,
      links: rows.map((r) => ({
        id: r.id,
        number: maskPhone(r.phone),
        canInvoice: r.canInvoice,
        linkedAt: r.linkedAt,
        userName: r.userName,
        isMine: r.userId === ctx.userId,
      })),
    };
  }),

  createCode: protectedProcedure.input(createCodeInput).mutation(async ({ ctx, input }) => {
    if (!canManage(ctx.role)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Only owners and accountants can connect WhatsApp numbers.",
      });
    }
    if (input.for === "teammate" && ctx.role !== "owner") {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Only an owner can create a WhatsApp code for a teammate.",
      });
    }
    const number = finaiNumber();
    if (!number) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "FinAI's WhatsApp number isn't configured yet (NEXT_PUBLIC_WHATSAPP_NUMBER).",
      });
    }

    let userId: string | null = ctx.userId;
    let canInvoice = true;
    if (input.for === "teammate") {
      userId = input.userId ?? null;
      canInvoice = input.canInvoice;
      if (userId) {
        const [member] = await db
          .select({ id: memberships.id })
          .from(memberships)
          .where(and(eq(memberships.orgId, ctx.orgId), eq(memberships.userId, userId)))
          .limit(1);
        if (!member) {
          throw new TRPCError({ code: "NOT_FOUND", message: "That person isn't on the team." });
        }
      }
    }

    const code = await createJoinCode({
      orgId: ctx.orgId,
      createdBy: ctx.userId,
      userId,
      canInvoice,
    });
    const [org] = await db
      .select({
        name: organizations.name,
        gstin: organizations.gstin,
        city: organizations.city,
        state: organizations.state,
      })
      .from(organizations)
      .where(eq(organizations.id, ctx.orgId))
      .limit(1);
    // The plan is on the sign-up that created the company, when there was one.
    const [signup] = await db
      .select({ plan: signupRequests.plan })
      .from(signupRequests)
      .where(eq(signupRequests.orgId, ctx.orgId))
      .orderBy(desc(signupRequests.createdAt))
      .limit(1);
    const [person] = userId
      ? await db.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1)
      : [];
    const who = {
      name: person?.name,
      teammate: input.for === "teammate",
      orgName: org?.name ?? "",
      gstin: org?.gstin,
      city: org?.city,
      state: org?.state,
      plan: signup?.plan,
    };
    const message = joinMessage(code.code, who);
    const link = waJoinLink(number, code.code, who);
    const qr = await QRCode.toDataURL(link, { margin: 1, width: 240, errorCorrectionLevel: "M" });

    await logActivity({
      orgId: ctx.orgId,
      actor: `user:${ctx.userId}`,
      action: "whatsapp:code_created",
      entityType: "whatsapp_join_code",
      entityRef: code.id,
      input: { for: input.for, userId, canInvoice },
      output: { expiresAt: code.expiresAt.toISOString() },
    }).catch(() => {});

    return { code: code.code, expiresAt: code.expiresAt, link, message, qr, canInvoice };
  }),

  unlink: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const [row] = await db
        .select({ phone: whatsappLinks.phone, userId: whatsappLinks.userId })
        .from(whatsappLinks)
        .where(and(eq(whatsappLinks.id, input.id), eq(whatsappLinks.orgId, ctx.orgId)))
        .limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "That number isn't linked." });

      const ownNumber = row.userId !== null && row.userId === ctx.userId;
      if (ctx.role !== "owner" && !(ctx.role === "accountant" && ownNumber)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only an owner can remove someone else's WhatsApp number.",
        });
      }

      await db
        .delete(whatsappLinks)
        .where(and(eq(whatsappLinks.id, input.id), eq(whatsappLinks.orgId, ctx.orgId)));

      await logActivity({
        orgId: ctx.orgId,
        actor: `user:${ctx.userId}`,
        action: "whatsapp:unlinked",
        entityType: "whatsapp_link",
        entityRef: input.id,
        output: { number: maskPhone(row.phone) },
      }).catch(() => {});

      return { ok: true };
    }),
});
