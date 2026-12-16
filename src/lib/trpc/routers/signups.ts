import { createHash, createHmac } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, count, eq, gt, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { signupRequests } from "@/lib/db/schema";
import { signupInput } from "@/lib/signups/rules";
import { publicProcedure, router } from "../init";

/** Sign-ups allowed from one IP address in an hour. */
export const SIGNUPS_PER_IP_PER_HOUR = 5;

// Only a keyed hash of the IP is stored, enough to count repeat submissions.
function hashIp(ip: string) {
  const key = process.env.BETTER_AUTH_SECRET;
  const h = key ? createHmac("sha256", key) : createHash("sha256");
  return h.update(ip).digest("hex");
}

export const signupsRouter = router({
  /** The landing page's sign-up form. Open to anyone; no account is created. */
  create: publicProcedure.input(signupInput).mutation(async ({ ctx, input }) => {
    // The hidden field was filled in, so a bot sent this. Answer as if it
    // worked and save nothing.
    if (input.website) return { ok: true as const };

    if (!db) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Sign-ups aren't available right now.",
      });
    }

    const ipHash = ctx.ip ? hashIp(ctx.ip) : null;
    if (ipHash) {
      const [{ n }] = await db
        .select({ n: count() })
        .from(signupRequests)
        .where(
          and(
            eq(signupRequests.ipHash, ipHash),
            gt(signupRequests.createdAt, sql`now() - interval '1 hour'`),
          ),
        );
      if (n >= SIGNUPS_PER_IP_PER_HOUR) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Too many sign-ups from this network. Please try again in an hour.",
        });
      }
    }

    await db.insert(signupRequests).values({
      plan: input.plan,
      companyName: input.companyName,
      businessType: input.businessType,
      industry: input.industry,
      gstin: input.gstin,
      pan: input.pan,
      turnover: input.turnover,
      contactName: input.fullName,
      contactRole: input.role,
      email: input.email,
      phone: `+91${input.phone}`,
      address: input.address,
      city: input.city,
      state: input.state,
      pincode: input.pin,
      accountingSoftware: input.books,
      teamSize: input.users,
      invoicesPerMonth: input.invoices,
      consentAt: new Date(),
      ipHash,
    });

    return { ok: true as const };
  }),
});
