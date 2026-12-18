import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { chartOfAccounts, organizations, users, sessions } from "@/lib/db/schema";
import { normaliseGstRates } from "@/lib/gst-rates";
import { getOrgGstRates } from "@/lib/org-gst-rates";
import { logActivity } from "./activity";
import { router, protectedProcedure } from "../init";
import { auth } from "@/lib/auth";

export const settingsRouter = router({
  org: protectedProcedure.query(async ({ ctx }) => {
    const [org] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, ctx.orgId))
      .limit(1);

    return org ?? null;
  }),

  updateOrg: protectedProcedure
    .input(
      z.object({
        name: z.string().min(1).optional(),
        gstin: z.string().max(15).optional(),
        pan: z.string().max(10).optional(),
        address: z.string().optional(),
        city: z.string().optional(),
        state: z.string().optional(),
        stateCode: z.string().max(2).optional(),
        pincode: z.string().max(6).optional(),
        phone: z.string().max(15).optional(),
        email: z.string().email().optional().or(z.literal("")),
        fiscalYearStart: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [org] = await db
        .update(organizations)
        .set({ ...input, updatedAt: new Date() })
        .where(eq(organizations.id, ctx.orgId))
        .returning();

      return org;
    }),

  /** The GST rates the company charges, for Settings → Tax Rates. */
  gstRates: protectedProcedure.query(async ({ ctx }) => ({
    selected: await getOrgGstRates(ctx.orgId),
    canEdit: ctx.role === "owner" || ctx.role === "accountant",
  })),

  setGstRates: protectedProcedure
    .input(z.object({ rates: z.array(z.number()) }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.role !== "owner" && ctx.role !== "accountant") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only owners and accountants can change the company's GST rates.",
        });
      }
      const rates = normaliseGstRates(input.rates);
      if (rates.length === 0) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Pick at least one GST rate." });
      }
      await db
        .update(organizations)
        .set({ gstRates: rates, updatedAt: new Date() })
        .where(eq(organizations.id, ctx.orgId));
      await logActivity({
        orgId: ctx.orgId,
        actor: `user:${ctx.userId}`,
        action: "settings:gst_rates_set",
        entityType: "organization",
        entityRef: ctx.orgId,
        input: { rates },
      });
      return { rates };
    }),

  incomeAccounts: protectedProcedure.query(async ({ ctx }) => {
    return db
      .select({ id: chartOfAccounts.id, code: chartOfAccounts.code, name: chartOfAccounts.name })
      .from(chartOfAccounts)
      .where(
        and(
          eq(chartOfAccounts.orgId, ctx.orgId),
          eq(chartOfAccounts.type, "income"),
        ),
      )
      .orderBy(chartOfAccounts.code);
  }),

  expenseAccounts: protectedProcedure.query(async ({ ctx }) => {
    return db
      .select({ id: chartOfAccounts.id, code: chartOfAccounts.code, name: chartOfAccounts.name })
      .from(chartOfAccounts)
      .where(
        and(
          eq(chartOfAccounts.orgId, ctx.orgId),
          eq(chartOfAccounts.type, "expense"),
        ),
      )
      .orderBy(chartOfAccounts.code);
  }),

  profile: protectedProcedure.query(async ({ ctx }) => {
    const [user] = await db
      .select({ id: users.id, name: users.name, email: users.email, createdAt: users.createdAt })
      .from(users)
      .where(eq(users.id, ctx.userId))
      .limit(1);
    return user ?? null;
  }),

  updateProfile: protectedProcedure
    .input(z.object({ name: z.string().min(1, "Name is required") }))
    .mutation(async ({ ctx, input }) => {
      const [user] = await db
        .update(users)
        .set({ name: input.name, updatedAt: new Date() })
        .where(eq(users.id, ctx.userId))
        .returning({ id: users.id, name: users.name, email: users.email });
      return user;
    }),

  changePassword: protectedProcedure
    .input(
      z.object({
        currentPassword: z.string().min(1),
        newPassword: z.string().min(8, "Password must be at least 8 characters"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await auth.api.changePassword({
        body: {
          currentPassword: input.currentPassword,
          newPassword: input.newPassword,
          revokeOtherSessions: false,
        },
        headers: new Headers(),
      });
      return { ok: true };
    }),

  activeSessions: protectedProcedure.query(async ({ ctx }) => {
    return db
      .select({
        id: sessions.id,
        ipAddress: sessions.ipAddress,
        userAgent: sessions.userAgent,
        createdAt: sessions.createdAt,
        expiresAt: sessions.expiresAt,
      })
      .from(sessions)
      .where(eq(sessions.userId, ctx.userId))
      .orderBy(sessions.createdAt);
  }),
});
