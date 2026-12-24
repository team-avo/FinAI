import { TRPCError } from "@trpc/server";
import { randomBytes } from "crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { AccountError, accountExists, createPasswordAccount } from "@/lib/auth/create-account";
import { db } from "@/lib/db/client";
import { invites, memberships, organizations, signupRequests, users } from "@/lib/db/schema";
import { sendInviteEmail } from "@/lib/email/resend";
import { protectedProcedure, publicProcedure, router } from "../init";
import { logActivity } from "./activity";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || "https://finai-avo.vercel.app";

const roleInput = z.enum(["owner", "accountant", "viewer"]);

/** Member management is owner-only (accountants/viewers can't change the team). */
function requireOwner(role: string | null) {
  if (role !== "owner") {
    throw new TRPCError({ code: "FORBIDDEN", message: "Only an owner can manage team members." });
  }
}

async function ownerCount(orgId: string): Promise<number> {
  const rows = await db
    .select({ id: memberships.id })
    .from(memberships)
    .where(and(eq(memberships.orgId, orgId), eq(memberships.role, "owner")));
  return rows.length;
}

export const membersRouter = router({
  // Any member (incl. a read-only CA) can see the team.
  list: protectedProcedure.query(async ({ ctx }) => {
    const rows = await db
      .select({
        userId: memberships.userId,
        role: memberships.role,
        name: users.name,
        email: users.email,
        joinedAt: memberships.createdAt,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.orgId, ctx.orgId))
      .orderBy(memberships.createdAt);
    return rows.map((r) => ({ ...r, isSelf: r.userId === ctx.userId }));
  }),

  // Add an existing pency.ai user to this org (e.g. invite your CA as "viewer").
  // A full email-invite-to-signup flow is a follow-up; this covers users who
  // already have a login.
  add: protectedProcedure
    .input(z.object({ email: z.string().email(), role: roleInput.default("viewer") }))
    .mutation(async ({ ctx, input }) => {
      requireOwner(ctx.role);
      const email = input.email.trim().toLowerCase();

      const [user] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      if (!user) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `No pency.ai account for ${input.email}. Ask them to sign up first, then add them.`,
        });
      }

      const [existing] = await db
        .select({ id: memberships.id })
        .from(memberships)
        .where(and(eq(memberships.orgId, ctx.orgId), eq(memberships.userId, user.id)))
        .limit(1);
      if (existing) {
        throw new TRPCError({ code: "CONFLICT", message: "That person is already on the team." });
      }

      const [row] = await db
        .insert(memberships)
        .values({ orgId: ctx.orgId, userId: user.id, role: input.role })
        .returning();

      await logActivity({
        orgId: ctx.orgId,
        actor: `user:${ctx.userId}`,
        action: "member:add",
        entityType: "membership",
        entityRef: user.id,
        input: { email, role: input.role },
        output: { ok: true },
      }).catch(() => {});

      return row;
    }),

  setRole: protectedProcedure
    .input(z.object({ userId: z.string(), role: roleInput }))
    .mutation(async ({ ctx, input }) => {
      requireOwner(ctx.role);

      const [target] = await db
        .select({ role: memberships.role })
        .from(memberships)
        .where(and(eq(memberships.orgId, ctx.orgId), eq(memberships.userId, input.userId)))
        .limit(1);
      if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "Member not found." });

      if (target.role === "owner" && input.role !== "owner" && (await ownerCount(ctx.orgId)) <= 1) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "You can't demote the last owner — promote someone else first.",
        });
      }

      await db
        .update(memberships)
        .set({ role: input.role })
        .where(and(eq(memberships.orgId, ctx.orgId), eq(memberships.userId, input.userId)));

      await logActivity({
        orgId: ctx.orgId,
        actor: `user:${ctx.userId}`,
        action: "member:setRole",
        entityType: "membership",
        entityRef: input.userId,
        input: { role: input.role },
        output: { ok: true },
      }).catch(() => {});

      return { ok: true };
    }),

  remove: protectedProcedure
    .input(z.object({ userId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      requireOwner(ctx.role);

      const [target] = await db
        .select({ role: memberships.role })
        .from(memberships)
        .where(and(eq(memberships.orgId, ctx.orgId), eq(memberships.userId, input.userId)))
        .limit(1);
      if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "Member not found." });

      if (target.role === "owner" && (await ownerCount(ctx.orgId)) <= 1) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "You can't remove the last owner." });
      }

      await db
        .delete(memberships)
        .where(and(eq(memberships.orgId, ctx.orgId), eq(memberships.userId, input.userId)));

      await logActivity({
        orgId: ctx.orgId,
        actor: `user:${ctx.userId}`,
        action: "member:remove",
        entityType: "membership",
        entityRef: input.userId,
        output: { ok: true },
      }).catch(() => {});

      return { ok: true };
    }),

  // Invite by email. If they already have an account, add them now; otherwise
  // create a pending invite and email a link to join when they sign up.
  invite: protectedProcedure
    .input(z.object({ email: z.string().email(), role: roleInput.default("viewer") }))
    .mutation(async ({ ctx, input }) => {
      requireOwner(ctx.role);
      const email = input.email.trim().toLowerCase();

      const [user] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      if (user) {
        const [existing] = await db
          .select({ id: memberships.id })
          .from(memberships)
          .where(and(eq(memberships.orgId, ctx.orgId), eq(memberships.userId, user.id)))
          .limit(1);
        if (existing)
          throw new TRPCError({ code: "CONFLICT", message: "That person is already on the team." });
        await db
          .insert(memberships)
          .values({ orgId: ctx.orgId, userId: user.id, role: input.role });
        await logActivity({
          orgId: ctx.orgId,
          actor: `user:${ctx.userId}`,
          action: "member:add",
          entityType: "membership",
          entityRef: user.id,
          input: { email, role: input.role },
          output: { ok: true },
        }).catch(() => {});
        return { status: "added" as const, email, url: null as string | null };
      }

      const token = randomBytes(24).toString("hex");
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      await db.insert(invites).values({
        orgId: ctx.orgId,
        email,
        role: input.role,
        token,
        invitedBy: ctx.userId,
        expiresAt,
      });

      const url = `${APP_URL}/invite/${token}`;
      const [org] = await db
        .select({ name: organizations.name })
        .from(organizations)
        .where(eq(organizations.id, ctx.orgId))
        .limit(1);
      const [inviter] = await db
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, ctx.userId))
        .limit(1);
      try {
        await sendInviteEmail({
          to: email,
          orgName: org?.name ?? "pency.ai",
          inviterName: inviter?.name ?? undefined,
          role: input.role,
          url,
        });
      } catch {
        // Email is best-effort — the owner can still copy and share the link.
      }
      await logActivity({
        orgId: ctx.orgId,
        actor: `user:${ctx.userId}`,
        action: "member:invite",
        entityType: "invite",
        entityRef: email,
        input: { email, role: input.role },
        output: { ok: true },
      }).catch(() => {});
      return { status: "invited" as const, email, url };
    }),

  // Public: show an invite so the (not-yet-logged-in) person can decide.
  inviteInfo: publicProcedure.input(z.object({ token: z.string() })).query(async ({ input }) => {
    const [inv] = await db.select().from(invites).where(eq(invites.token, input.token)).limit(1);
    if (!inv) return null;
    const [org] = await db
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, inv.orgId))
      .limit(1);
    // An approved company's owner invite: their name from the sign-up form.
    const [signup] = await db
      .select({ contactName: signupRequests.contactName })
      .from(signupRequests)
      .where(eq(signupRequests.inviteId, inv.id))
      .limit(1);
    return {
      orgName: org?.name ?? "pency.ai",
      email: inv.email,
      role: inv.role,
      status: inv.status,
      expired: inv.expiresAt.getTime() < Date.now(),
      /** No account yet: the invite page asks them to choose a password. */
      hasAccount: await accountExists(inv.email),
      suggestedName: signup?.contactName ?? null,
    };
  }),

  // Public: accept an invite by creating the account for its email, with a
  // password the person chooses. The invite token is the proof: only someone
  // who received the link can use it, once, before it expires. The page then
  // signs them in with the same password.
  acceptInviteNewAccount: publicProcedure
    .input(
      z.object({
        token: z.string().min(1).max(128),
        name: z.string().trim().min(1, "Please enter your name.").max(120),
        password: z.string().min(8).max(128),
      }),
    )
    .mutation(async ({ input }) => {
      const [inv] = await db.select().from(invites).where(eq(invites.token, input.token)).limit(1);
      if (!inv || inv.status !== "pending")
        throw new TRPCError({ code: "NOT_FOUND", message: "This link is no longer valid." });
      if (inv.expiresAt.getTime() < Date.now())
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This link has expired. Ask the pency.ai team to send a new one.",
        });

      let user: { id: string };
      try {
        user = await createPasswordAccount({
          email: inv.email,
          name: input.name,
          password: input.password,
        });
      } catch (err) {
        if (err instanceof AccountError)
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        throw err;
      }

      // Claim the invite and join the company in one step, so a second click
      // or a reused link can't do it twice.
      const joined = await db.transaction(async (tx) => {
        const [claimed] = await tx
          .update(invites)
          .set({ status: "accepted" })
          .where(and(eq(invites.id, inv.id), eq(invites.status, "pending")))
          .returning({ id: invites.id });
        if (!claimed) return false;
        await tx.insert(memberships).values({ orgId: inv.orgId, userId: user.id, role: inv.role });
        return true;
      });
      if (!joined) {
        await db.delete(users).where(eq(users.id, user.id));
        throw new TRPCError({ code: "CONFLICT", message: "This link has already been used." });
      }
      await logActivity({
        orgId: inv.orgId,
        actor: `user:${user.id}`,
        action: "invite:accepted",
        entityType: "membership",
        entityRef: user.id,
        output: { role: inv.role, newAccount: true },
      }).catch(() => {});
      return { email: inv.email };
    }),

  // Accept an invite — the logged-in user whose email matches joins the org.
  acceptInvite: protectedProcedure
    .input(z.object({ token: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const [inv] = await db.select().from(invites).where(eq(invites.token, input.token)).limit(1);
      if (!inv || inv.status !== "pending")
        throw new TRPCError({ code: "NOT_FOUND", message: "This invite is no longer valid." });
      if (inv.expiresAt.getTime() < Date.now())
        throw new TRPCError({ code: "BAD_REQUEST", message: "This invite has expired." });

      const [me] = await db
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, ctx.userId))
        .limit(1);
      if (!me || me.email.toLowerCase() !== inv.email.toLowerCase()) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: `This invite is for ${inv.email}. Sign in with that email to accept.`,
        });
      }

      const [existing] = await db
        .select({ id: memberships.id })
        .from(memberships)
        .where(and(eq(memberships.orgId, inv.orgId), eq(memberships.userId, ctx.userId)))
        .limit(1);
      if (!existing)
        await db
          .insert(memberships)
          .values({ orgId: inv.orgId, userId: ctx.userId, role: inv.role });
      await db.update(invites).set({ status: "accepted" }).where(eq(invites.id, inv.id));
      await logActivity({
        orgId: inv.orgId,
        actor: `user:${ctx.userId}`,
        action: "invite:accepted",
        entityType: "membership",
        entityRef: ctx.userId,
        output: { role: inv.role },
      }).catch(() => {});
      return { ok: true };
    }),
});
