import { TRPCError } from "@trpc/server";
import {
  and,
  count,
  desc,
  eq,
  getTableColumns,
  gt,
  ilike,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { z } from "zod";
import { PERIOD_KINDS, periodFor } from "@/lib/admin/periods";
import {
  companyDetail,
  companyRows,
  paymentsLive,
  setCompanyPlan,
  totalRevenue,
} from "@/lib/admin/reports";
import { isSuperAdmin } from "@/lib/auth/super-admin";
import { db } from "@/lib/db/client";
import { invites, signupRequests, users } from "@/lib/db/schema";
import { approvalLink, approveSignup, resendApproval } from "@/lib/signups/approve";
import { PLAN_IDS, SIGNUP_STATUSES } from "@/lib/signups/rules";
import { publicProcedure, router } from "../init";

/**
 * The FinAI super-admin portal (/admin). Everything here is for the FinAI team
 * only and spans every customer, so it never uses the caller's org.
 * Analytics is meant to join this router as its own section.
 */

/** Super admins only, checked on every call. */
const adminProcedure = publicProcedure.use(async ({ ctx, next }) => {
  if (!ctx.userId) throw new TRPCError({ code: "UNAUTHORIZED" });
  if (!(await isSuperAdmin(ctx.userId))) throw new TRPCError({ code: "FORBIDDEN" });
  return next({ ctx: { ...ctx, userId: ctx.userId } });
});

export const SIGNUPS_PAGE_SIZE = 25;

// The IP hash is only for rate limiting; the portal never needs it.
const { ipHash: _ipHash, ...signupColumns } = getTableColumns(signupRequests);

/** `%term%` for ILIKE, with the user's own % and _ matched literally. */
const containing = (term: string) => `%${term.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

const signupsRouter = router({
  /** Headline numbers for the top of the sign-ups page. */
  summary: adminProcedure.query(async () => {
    const [byStatus, byPlan, [{ n: lastWeek }]] = await Promise.all([
      db
        .select({ status: signupRequests.status, n: count() })
        .from(signupRequests)
        .groupBy(signupRequests.status),
      db
        .select({ plan: signupRequests.plan, n: count() })
        .from(signupRequests)
        .groupBy(signupRequests.plan),
      db
        .select({ n: count() })
        .from(signupRequests)
        .where(gt(signupRequests.createdAt, sql`now() - interval '7 days'`)),
    ]);
    const statuses = Object.fromEntries(SIGNUP_STATUSES.map((s) => [s, 0])) as Record<
      (typeof SIGNUP_STATUSES)[number],
      number
    >;
    for (const r of byStatus) statuses[r.status] = r.n;
    const plans = Object.fromEntries(PLAN_IDS.map((p) => [p, 0])) as Record<
      (typeof PLAN_IDS)[number],
      number
    >;
    for (const r of byPlan) plans[r.plan] = r.n;
    const total = byStatus.reduce((sum, r) => sum + r.n, 0);
    return { total, lastWeek, statuses, plans };
  }),

  /** Newest first, filtered, a page at a time. */
  list: adminProcedure
    .input(
      z.object({
        status: z.enum(SIGNUP_STATUSES).optional(),
        plan: z.enum(PLAN_IDS).optional(),
        search: z.string().trim().max(100).optional(),
        page: z.number().int().min(1).max(10_000).default(1),
      }),
    )
    .query(async ({ input }) => {
      const conditions: SQL[] = [];
      if (input.status) conditions.push(eq(signupRequests.status, input.status));
      if (input.plan) conditions.push(eq(signupRequests.plan, input.plan));
      if (input.search) {
        const term = containing(input.search);
        const anyField = or(
          ilike(signupRequests.companyName, term),
          ilike(signupRequests.contactName, term),
          ilike(signupRequests.email, term),
          ilike(signupRequests.gstin, term),
          ilike(signupRequests.city, term),
        );
        if (anyField) conditions.push(anyField);
      }
      const where = conditions.length ? and(...conditions) : undefined;

      const [rows, [{ n: total }]] = await Promise.all([
        db
          .select({
            ...signupColumns,
            statusChangedByName: users.name,
            // Has the approved owner set their password yet, and until when
            // does their link work? (The token itself is fetched on demand.)
            inviteStatus: invites.status,
            inviteExpiresAt: invites.expiresAt,
          })
          .from(signupRequests)
          .leftJoin(users, eq(users.id, signupRequests.statusChangedBy))
          .leftJoin(invites, eq(invites.id, signupRequests.inviteId))
          .where(where)
          .orderBy(desc(signupRequests.createdAt), desc(signupRequests.id))
          .limit(SIGNUPS_PAGE_SIZE)
          .offset((input.page - 1) * SIGNUPS_PAGE_SIZE),
        db.select({ n: count() }).from(signupRequests).where(where),
      ]);
      return { rows, total, page: input.page, pageSize: SIGNUPS_PAGE_SIZE };
    }),

  /**
   * Move a sign-up along: new → contacted (or rejected). "Approved" isn't set
   * here: it comes only from `approve`, which also creates the account.
   */
  setStatus: adminProcedure
    .input(
      z.object({
        id: z.string().min(1).max(64),
        status: z.enum(["new", "contacted", "rejected"]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [row] = await db
        .update(signupRequests)
        .set({ status: input.status, statusChangedAt: sql`now()`, statusChangedBy: ctx.userId })
        .where(and(eq(signupRequests.id, input.id), ne(signupRequests.status, "approved")))
        .returning({ id: signupRequests.id, status: signupRequests.status });
      if (row) return row;
      const [exists] = await db
        .select({ id: signupRequests.id })
        .from(signupRequests)
        .where(eq(signupRequests.id, input.id))
        .limit(1);
      throw exists
        ? new TRPCError({ code: "CONFLICT", message: "This company is already approved." })
        : new TRPCError({ code: "NOT_FOUND", message: "That sign-up no longer exists." });
    }),

  /** Approve: create the company and its owner invite, and email the link. */
  approve: adminProcedure
    .input(z.object({ id: z.string().min(1).max(64) }))
    .mutation(({ ctx, input }) => approveSignup(input.id, ctx.userId)),

  /** Email the set-password link again (a fresh one if it expired). */
  resendEmail: adminProcedure
    .input(z.object({ id: z.string().min(1).max(64) }))
    .mutation(({ input }) => resendApproval(input.id)),

  /** The current set-password link, for the team to copy and send themselves. */
  inviteLink: adminProcedure
    .input(z.object({ id: z.string().min(1).max(64) }))
    .mutation(({ input }) => approvalLink(input.id)),
});

/** A reporting period: this month / quarter / half / year, or one before it. */
const periodInput = z.object({
  kind: z.enum(PERIOD_KINDS).default("month"),
  /** 0 is the current period; -1 the one before. Up to 20 years back. */
  offset: z.number().int().min(-240).max(0).default(0),
});

const reportsRouter = router({
  /**
   * Every customer company, with its revenue in the period, plus the period's
   * total for the one before it. Revenue is "not live" until the first payment
   * is recorded; the portal shows ₹XX until then.
   */
  companies: adminProcedure.input(periodInput).query(async ({ input }) => {
    const period = periodFor(input.kind, input.offset);
    const previous = input.kind === "all" ? null : periodFor(input.kind, input.offset - 1);
    const [rows, live, previousRevenue] = await Promise.all([
      companyRows(period),
      paymentsLive(),
      previous ? totalRevenue(previous) : null,
    ]);
    return {
      period,
      previous: previous && { label: previous.label, revenue: previousRevenue ?? 0 },
      paymentsLive: live,
      rows,
    };
  }),

  /** One company in full, with its revenue in the period and this financial year. */
  company: adminProcedure
    .input(periodInput.extend({ orgId: z.string().min(1).max(64) }))
    .query(async ({ input }) => {
      const period = periodFor(input.kind, input.offset);
      const detail = await companyDetail(input.orgId, period, periodFor("year"));
      if (!detail) {
        throw new TRPCError({ code: "NOT_FOUND", message: "That company no longer exists." });
      }
      return { ...detail, period, paymentsLive: await paymentsLive() };
    }),

  /** Change a company's plan, or clear it to fall back to its sign-up's. */
  setPlan: adminProcedure
    .input(z.object({ orgId: z.string().min(1).max(64), plan: z.enum(PLAN_IDS).nullable() }))
    .mutation(async ({ input }) => {
      if (!(await setCompanyPlan(input.orgId, input.plan))) {
        throw new TRPCError({ code: "NOT_FOUND", message: "That company no longer exists." });
      }
      return { orgId: input.orgId, plan: input.plan };
    }),
});

export const adminRouter = router({
  /** Lets the app show its "Super admin" link only to super admins. */
  access: publicProcedure.query(async ({ ctx }) => ({
    isSuperAdmin: ctx.userId ? await isSuperAdmin(ctx.userId) : false,
  })),
  signups: signupsRouter,
  reports: reportsRouter,
});
