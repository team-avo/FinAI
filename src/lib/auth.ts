import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { trustedOrigins } from "@/lib/auth-origins";
import { db } from "@/lib/db/client";
import { accounts, sessions, users, verifications } from "@/lib/db/schema";
import { emailConfigured, sendVerifyEmail } from "@/lib/email/resend";
import { whatsappCode } from "./auth/whatsapp-code-plugin";

export const auth = betterAuth({
  secret: process.env.BETTER_AUTH_SECRET ?? "dev-secret-change-before-production",
  baseURL: process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
  // pency.ai and the old Vercel address both sign in during the move.
  trustedOrigins: trustedOrigins(),

  database: drizzleAdapter(db, {
    provider: "pg",
    schema: { user: users, session: sessions, account: accounts, verification: verifications },
  }),

  emailAndPassword: {
    enabled: true,
    requireEmailVerification: false,
  },

  // Companies that sign themselves up get a "Confirm your email" link at the
  // end of sign-up (see src/lib/signup). Signing in doesn't wait for it.
  emailVerification: {
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      if (!emailConfigured()) {
        console.error("[auth] RESEND_API_KEY isn't set, so the confirm-email link wasn't sent");
        return;
      }
      await sendVerifyEmail({ to: user.email, name: user.name, url });
    },
  },

  // Sign-up and sign-in with a six-digit code sent on WhatsApp.
  plugins: [whatsappCode()],

  hooks: {
    // Nobody can create an email + password account from the browser: a
    // company signs up at /signup, which confirms the owner's WhatsApp number
    // first (see src/lib/auth/whatsapp-code-plugin.ts), and team members join
    // from an invite. Calls made on the server, like the seed scripts, have no
    // request and still work.
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/sign-up/email" && ctx.request) {
        throw new APIError("FORBIDDEN", {
          message: "Sign up at pency.ai/signup.",
        });
      }
    }),
  },
});

export type Session = typeof auth.$Infer.Session;
export type User = typeof auth.$Infer.Session.user;
