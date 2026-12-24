import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { eq } from "drizzle-orm";
import * as z from "zod";
import { db } from "@/lib/db/client";
import { organizations, users } from "@/lib/db/schema";
import { CodeError, existingAccount, redeemCode } from "@/lib/signup/codes";
import { setUpNewCompany } from "@/lib/signup/company";

/**
 * Signs a person in with the six-digit code sent to their WhatsApp.
 *
 * POST /api/auth/whatsapp-code/verify { codeId, code }
 *
 * For a sign-up code it also makes the account and the company (see
 * setUpNewCompany); the person sets a password at the end of sign-up. For a
 * sign-in code it opens the account the code was sent for. Either way it sets
 * the session cookie, like any other sign-in.
 */
export const whatsappCode = () =>
  ({
    id: "whatsapp-code",
    endpoints: {
      verifyWhatsAppCode: createAuthEndpoint(
        "/whatsapp-code/verify",
        {
          method: "POST",
          body: z.object({
            codeId: z.string().min(1).max(64),
            code: z.string().regex(/^\d{6}$/),
          }),
        },
        async (ctx) => {
          let row: Awaited<ReturnType<typeof redeemCode>>;
          try {
            row = await redeemCode(ctx.body.codeId, ctx.body.code);
          } catch (err) {
            if (err instanceof CodeError) {
              throw new APIError("BAD_REQUEST", {
                message: err.message,
                code: err.kind,
                ...err.extra,
              });
            }
            throw err;
          }

          let userId: string;
          if (row.purpose === "signin") {
            if (!row.userId)
              throw new APIError("BAD_REQUEST", { message: "That code can't sign you in." });
            userId = row.userId;
          } else {
            const email = row.email?.trim().toLowerCase() ?? "";
            const name = row.name?.trim() ?? "";
            if (!email || !name)
              throw new APIError("BAD_REQUEST", { message: "Start sign-up again." });
            // Someone may have signed up with these details since the code went out.
            if (await existingAccount({ phone: row.phone, email })) {
              throw new APIError("CONFLICT", {
                message: "This email or number already has a pency.ai account.",
                code: "existing",
              });
            }
            const user = await ctx.context.internalAdapter.createUser({
              email,
              name,
              emailVerified: false,
            });
            try {
              await setUpNewCompany({ userId: user.id, name, email, code: row });
            } catch (err) {
              // Undo the half-made account so the person can try again.
              await db.delete(organizations).where(eq(organizations.id, `org_${user.id}`));
              await db.delete(users).where(eq(users.id, user.id));
              throw err;
            }
            userId = user.id;
          }

          const user = await ctx.context.internalAdapter.findUserById(userId);
          if (!user)
            throw new APIError("BAD_REQUEST", { message: "That account no longer exists." });
          const session = await ctx.context.internalAdapter.createSession(user.id);
          if (!session)
            throw new APIError("INTERNAL_SERVER_ERROR", { message: "Couldn't sign you in." });
          await setSessionCookie(ctx, { session, user });
          return ctx.json({ ok: true, purpose: row.purpose });
        },
      ),
    },
    rateLimit: [
      {
        pathMatcher: (path: string) => path.startsWith("/whatsapp-code/"),
        window: 60,
        max: 10,
      },
    ],
  }) satisfies BetterAuthPlugin;
