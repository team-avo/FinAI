import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db/client";
import { organizations, orgSignups, users, whatsappLinks, zohoConnections } from "@/lib/db/schema";
import { checkGstin, GSTIN_SHAPE } from "@/lib/gst/gstin";
import { gstLookupSetUp, isActive, lookupGstin } from "@/lib/gst/lookup";
import {
  CodeError,
  codeDelivery,
  existingAccount,
  indianMobile,
  issueCode,
  prettyIndianMobile,
} from "@/lib/signup/codes";
import {
  askToJoin,
  finishSignup,
  gstinTakenBy,
  openSignup,
  saveBusinessDetails,
  setSignupStep,
} from "@/lib/signup/company";
import { brokenPasswordRules, PASSWORD_MAX } from "@/lib/signup/password-rules";
import { EMAIL, PAN, PLAN_IDS, STATES } from "@/lib/signups/rules";
import { findConnectionForUserOrg } from "@/lib/zoho/auth";
import { zohoFetch } from "@/lib/zoho/client";
import { protectedProcedure, publicProcedure, router } from "../init";

/**
 * The self sign-up at /signup. Step 1 (name, email, WhatsApp number) and the
 * code are open to anyone; the code itself is checked by the auth plugin
 * (/api/auth/whatsapp-code/verify), which signs the person in. Everything
 * after that needs the session it made.
 */

function codeErrorToTrpc(err: unknown): never {
  if (err instanceof CodeError) {
    throw new TRPCError({
      code: err.kind === "too_many" || err.kind === "paused" ? "TOO_MANY_REQUESTS" : "BAD_REQUEST",
      message: err.message,
      cause: err,
    });
  }
  throw err;
}

const ownerOnly = protectedProcedure.use(async ({ ctx, next }) => {
  if (ctx.role !== "owner") {
    throw new TRPCError({ code: "FORBIDDEN", message: "Only the account owner can do this." });
  }
  return next();
});

/** An owner whose sign-up isn't finished yet. */
const signingUp = ownerOnly.use(async ({ ctx, next }) => {
  const signup = await openSignup(ctx.orgId);
  if (!signup) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Your sign-up is already finished.",
    });
  }
  return next({ ctx: { ...ctx, signup } });
});

/** Whatever was found in Zoho's organization record that looks like a GSTIN. */
function gstinIn(record: unknown): string | null {
  if (!record || typeof record !== "object") return null;
  for (const value of Object.values(record as Record<string, unknown>)) {
    if (typeof value === "string" && GSTIN_SHAPE.test(value.trim().toUpperCase())) {
      return value.trim().toUpperCase();
    }
  }
  return null;
}

/** When each person last asked for the confirm-email link again (best effort, per server). */
const lastEmailLink = new Map<string, number>();

const phoneMasked = (phone: string) => `+91 ••••• •${phone.slice(-4)}`;

export const selfSignupRouter = router({
  /**
   * Step 1: send the sign-up code. When the email or number already has an
   * account nothing is sent and the page shows "Welcome back".
   */
  sendCode: publicProcedure
    .input(
      z.object({
        name: z.string().trim().min(1).max(120),
        email: z.string().trim().toLowerCase().max(255).regex(EMAIL),
        phone: z.string().max(20),
        consent: z.literal(true),
        plan: z.enum(PLAN_IDS).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const phone = indianMobile(input.phone);
      if (!phone) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Enter a 10-digit Indian mobile number.",
        });
      }
      if (await existingAccount({ phone, email: input.email }))
        return { kind: "existing" as const };
      try {
        const sent = await issueCode({
          purpose: "signup",
          phone,
          name: input.name,
          email: input.email,
          plan: input.plan ?? null,
          ip: ctx.ip,
        });
        return {
          kind: "sent" as const,
          codeId: sent.id,
          to: prettyIndianMobile(phone),
          resendAt: sent.resendAt,
        };
      } catch (err) {
        codeErrorToTrpc(err);
      }
    }),

  /**
   * "Send me a code" on the Welcome back screen: a sign-in code to the
   * WhatsApp number on the account. Answers the same way whether or not the
   * email or number has an account, so it can't be used to find out.
   */
  sendSignInCode: publicProcedure
    .input(z.object({ who: z.string().trim().min(3).max(255) }))
    .mutation(async ({ ctx, input }) => {
      const asEmail = input.who.includes("@") ? input.who.toLowerCase() : null;
      const asPhone = asEmail ? null : indianMobile(input.who);
      if (!asEmail && !asPhone) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Enter your email or your 10-digit WhatsApp number.",
        });
      }
      const account = await existingAccount({ phone: asPhone, email: asEmail });
      if (!account?.userId || !account.phone) return { kind: "no_number" as const };
      try {
        const sent = await issueCode({
          purpose: "signin",
          phone: account.phone,
          userId: account.userId,
          ip: ctx.ip,
        });
        return {
          kind: "sent" as const,
          codeId: sent.id,
          to: phoneMasked(account.phone),
          resendAt: sent.resendAt,
        };
      } catch (err) {
        codeErrorToTrpc(err);
      }
    }),

  /** Whether WhatsApp said it couldn't deliver the code (e.g. no WhatsApp on that number). */
  codeStatus: publicProcedure
    .input(z.object({ codeId: z.string().min(1).max(64) }))
    .query(async ({ input }) => {
      const status = await codeDelivery(input.codeId);
      return { error: status?.error ?? null };
    }),

  /** Where the signed-in owner is in sign-up, and what they've given so far. */
  state: ownerOnly.query(async ({ ctx }) => {
    const signup = await openSignup(ctx.orgId);
    if (!signup) return null;
    const [org] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, ctx.orgId))
      .limit(1);
    const [me] = await db
      .select({ name: users.name, email: users.email, phone: whatsappLinks.phone })
      .from(users)
      .leftJoin(whatsappLinks, eq(whatsappLinks.userId, users.id))
      .where(eq(users.id, ctx.userId))
      .limit(1);
    const zoho = await findConnectionForUserOrg(ctx.userId, ctx.orgId);
    return {
      step: signup.step as "business" | "software" | "password",
      softwareSkipped: signup.softwareSkipped,
      person: {
        name: me?.name ?? "",
        email: me?.email ?? "",
        phone: me?.phone ? prettyIndianMobile(me.phone) : "",
      },
      business:
        signup.step === "business"
          ? null
          : {
              name: org?.name ?? "",
              gstin: org?.gstin ?? null,
              pan: org?.pan ?? null,
              address: org?.address ?? "",
              state: org?.state ?? "",
            },
      zoho: zoho ? { orgName: zoho.zohoOrgName ?? "Zoho Books" } : null,
      // Whether "Get my details" can read the GST record, or only the GSTIN itself.
      gstLookup: gstLookupSetUp(),
    };
  }),

  /** "Get my details": check the GSTIN, and fill in what the GST record says. */
  checkGstin: signingUp
    .input(z.object({ gstin: z.string().max(20) }))
    .mutation(async ({ ctx, input }) => {
      const check = checkGstin(input.gstin);
      if (!check.ok) return { kind: "invalid" as const, reason: check.reason };
      if (await gstinTakenBy(check.gstin, ctx.orgId))
        return { kind: "taken" as const, gstin: check.gstin };
      const derived = { gstin: check.gstin, pan: check.pan, state: check.state };
      const found = await lookupGstin(check.gstin);
      if (found.kind === "not_found") return { kind: "not_found" as const, gstin: check.gstin };
      if (found.kind === "unavailable")
        return { kind: "unavailable" as const, why: found.why, derived };
      return {
        kind: "found" as const,
        derived,
        record: {
          legalName: found.record.legalName,
          status: found.record.status,
          active: isActive(found.record),
          address: found.record.address,
          state: found.record.state || check.state,
        },
      };
    }),

  /** Step 2: save the business (from a GSTIN, or a PAN for businesses without GST). */
  saveBusiness: signingUp
    .input(
      z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("gst"),
          gstin: z.string().max(20),
          legalName: z.string().trim().min(2).max(200),
          address: z.string().trim().min(5).max(500),
        }),
        z.object({
          kind: z.literal("pan"),
          pan: z.string().trim().toUpperCase().regex(PAN),
          businessName: z.string().trim().min(2).max(200),
          address: z.string().trim().min(5).max(500),
          state: z.enum(STATES),
        }),
      ]),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.kind === "pan") {
        await saveBusinessDetails(ctx.orgId, { ...input });
        return { ok: true as const };
      }
      const check = checkGstin(input.gstin);
      if (!check.ok) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "We can’t find this GSTIN. Check the last few characters.",
        });
      }
      if (await gstinTakenBy(check.gstin, ctx.orgId)) {
        throw new TRPCError({ code: "CONFLICT", message: "This business is already on pency.ai." });
      }
      // The record, when there is one, has the last word on name, address and status.
      const found = await lookupGstin(check.gstin);
      if (found.kind === "found" && !isActive(found.record)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This GSTIN is cancelled, so it can’t be used on an invoice.",
        });
      }
      await saveBusinessDetails(ctx.orgId, {
        kind: "gst",
        gstin: check.gstin,
        pan: check.pan,
        legalName: found.kind === "found" ? found.record.legalName : input.legalName,
        address: found.kind === "found" ? found.record.address : input.address,
        state: found.kind === "found" && found.record.state ? found.record.state : check.state,
        source: found.kind === "found" ? "lookup" : "typed",
      });
      return { ok: true as const };
    }),

  /** "Ask to join" a business that is already on pency.ai. */
  askToJoin: signingUp
    .input(z.object({ gstin: z.string().max(20) }))
    .mutation(async ({ ctx, input }) => {
      const check = checkGstin(input.gstin);
      if (!check.ok)
        throw new TRPCError({ code: "BAD_REQUEST", message: "That GSTIN isn't valid." });
      return askToJoin({
        requesterUserId: ctx.userId,
        requesterOrgId: ctx.orgId,
        gstin: check.gstin,
      });
    }),

  /** Go back to step 2 to change the business. */
  editBusiness: signingUp.mutation(async ({ ctx }) => {
    await setSignupStep(ctx.orgId, "business");
    return { ok: true as const };
  }),

  /** "I'll do this later" on step 3. */
  skipSoftware: signingUp.mutation(async ({ ctx }) => {
    await setSignupStep(ctx.orgId, "password", { softwareSkipped: true });
    return { ok: true as const };
  }),

  /** What's in the Zoho Books company that was just connected. */
  zohoSummary: signingUp.query(async ({ ctx }) => {
    const conn = await findConnectionForUserOrg(ctx.userId, ctx.orgId);
    if (!conn) return null;
    const [org] = await db
      .select({ gstin: organizations.gstin })
      .from(organizations)
      .where(eq(organizations.id, ctx.orgId))
      .limit(1);
    let zohoGstin: string | null = null;
    let clients: number | null = null;
    let moreClients = false;
    let companies: { id: string; name: string }[] = [];
    try {
      const detail = await zohoFetch<{ organization?: unknown }>(
        conn,
        `/organizations/${conn.zohoOrgId}`,
        {
          skipOrgId: true,
        },
      );
      zohoGstin = gstinIn(detail.organization);
    } catch {}
    try {
      const list = await zohoFetch<{
        contacts?: unknown[];
        page_context?: { has_more_page?: boolean };
      }>(conn, "/contacts", { query: { contact_type: "customer", per_page: 200, page: 1 } });
      clients = list.contacts?.length ?? 0;
      moreClients = !!list.page_context?.has_more_page;
    } catch {}
    try {
      const all = await zohoFetch<{ organizations?: { organization_id: string; name: string }[] }>(
        conn,
        "/organizations",
        { skipOrgId: true },
      );
      companies = (all.organizations ?? []).map((o) => ({ id: o.organization_id, name: o.name }));
    } catch {}
    return {
      orgName: conn.zohoOrgName ?? "Zoho Books",
      zohoOrgId: conn.zohoOrgId,
      gstin: zohoGstin,
      ourGstin: org?.gstin ?? null,
      gstinMatches: zohoGstin && org?.gstin ? zohoGstin === org.gstin : null,
      clients,
      moreClients,
      companies,
    };
  }),

  /** "Choose another company" when the Zoho account has more than one. */
  chooseZohoCompany: signingUp
    .input(z.object({ zohoOrgId: z.string().min(1).max(40) }))
    .mutation(async ({ ctx, input }) => {
      const conn = await findConnectionForUserOrg(ctx.userId, ctx.orgId);
      if (!conn)
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Connect Zoho Books first." });
      const all = await zohoFetch<{ organizations?: { organization_id: string; name: string }[] }>(
        conn,
        "/organizations",
        { skipOrgId: true },
      );
      const pick = all.organizations?.find((o) => o.organization_id === input.zohoOrgId);
      if (!pick)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "That Zoho company isn't in your account.",
        });
      await db
        .update(zohoConnections)
        .set({ zohoOrgId: pick.organization_id, zohoOrgName: pick.name, updatedAt: new Date() })
        .where(and(eq(zohoConnections.id, conn.id), eq(zohoConnections.orgId, ctx.orgId)));
      return { ok: true as const };
    }),

  /** "Continue" once Zoho Books is connected: the books are kept there. */
  confirmZoho: signingUp.mutation(async ({ ctx }) => {
    const conn = await findConnectionForUserOrg(ctx.userId, ctx.orgId);
    if (!conn)
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Connect Zoho Books first." });
    await db
      .update(organizations)
      .set({ booksSystem: "zoho", updatedAt: new Date() })
      .where(eq(organizations.id, ctx.orgId));
    await setSignupStep(ctx.orgId, "password", { softwareSkipped: false });
    return { ok: true as const };
  }),

  /** The last step: set a password, finish sign-up, and send the confirm-email link. */
  setPassword: signingUp
    .input(z.object({ password: z.string().min(1).max(PASSWORD_MAX) }))
    .mutation(async ({ ctx, input }) => {
      const [me] = await db
        .select({ name: users.name, email: users.email, phone: whatsappLinks.phone })
        .from(users)
        .leftJoin(whatsappLinks, eq(whatsappLinks.userId, users.id))
        .where(eq(users.id, ctx.userId))
        .limit(1);
      if (!me) throw new TRPCError({ code: "UNAUTHORIZED" });
      if (brokenPasswordRules(input.password, me).length > 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Your password doesn’t meet the rules yet.",
        });
      }
      const authCtx = await auth.$context;
      const accounts = await authCtx.internalAdapter.findAccounts(ctx.userId);
      if (!accounts.some((a) => a.providerId === "credential" && a.password)) {
        await authCtx.internalAdapter.linkAccount({
          userId: ctx.userId,
          providerId: "credential",
          accountId: ctx.userId,
          password: await authCtx.password.hash(input.password),
        });
      }
      await finishSignup(ctx.orgId);
      try {
        await auth.api.sendVerificationEmail({
          body: { email: me.email, callbackURL: "/dashboard" },
        });
      } catch (err) {
        console.error(
          "[signup] confirm-email link failed:",
          err instanceof Error ? err.message : err,
        );
      }
      return { ok: true as const };
    }),

  /** "Resend link" on the dashboard's confirm-email banner. */
  resendEmailLink: protectedProcedure.mutation(async ({ ctx }) => {
    const last = lastEmailLink.get(ctx.userId) ?? 0;
    if (Date.now() - last < 60_000) {
      throw new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: "We just sent one. Check your inbox.",
      });
    }
    lastEmailLink.set(ctx.userId, Date.now());
    const [me] = await db
      .select({ email: users.email, verified: users.emailVerified })
      .from(users)
      .where(eq(users.id, ctx.userId))
      .limit(1);
    if (!me || me.verified) return { sent: false };
    await auth.api.sendVerificationEmail({ body: { email: me.email, callbackURL: "/dashboard" } });
    return { sent: true };
  }),

  /** Hide the "Next steps" card on Home. */
  hideNextSteps: ownerOnly.mutation(async ({ ctx }) => {
    await db
      .update(orgSignups)
      .set({ nextStepsHiddenAt: new Date() })
      .where(eq(orgSignups.orgId, ctx.orgId));
    return { ok: true as const };
  }),
});
