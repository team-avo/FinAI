import { type NextRequest, NextResponse } from "next/server";
import { readOAuthState } from "@/lib/auth/oauth-state";
import { db } from "@/lib/db/client";
import { gmailConnections } from "@/lib/db/schema";
import {
  exchangeGmailCode,
  GMAIL_SCOPE,
  getGmailAddress,
  revokeGoogleToken,
} from "@/lib/gmail/google";
import { sealRefreshToken, startGmailWatch } from "@/lib/gmail/scan";
import { gmailCallbackUrl, settingsUrl } from "@/lib/gmail/urls";
import { logActivity } from "@/lib/trpc/routers/activity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Google sends the person back here after they allow (or refuse) Gmail access.
 * Keeps the refresh token, encrypted, and asks Gmail to notify pency.ai of new
 * email. Only email received from now on is looked at.
 */
export async function GET(req: NextRequest) {
  const params = new URL(req.url).searchParams;
  const fail = (error: string) => NextResponse.redirect(settingsUrl(req, { error }));

  if (params.get("error")) {
    return fail(
      params.get("error") === "access_denied"
        ? "Gmail wasn't connected: access wasn't allowed."
        : `Google sign-in failed: ${params.get("error")}`,
    );
  }
  const code = params.get("code");
  const ids = readOAuthState(params.get("state") ?? "", "gmail");
  if (!code || !ids) return fail("That Gmail sign-in link expired. Please try again.");

  let tokens: Awaited<ReturnType<typeof exchangeGmailCode>>;
  let email: string;
  try {
    tokens = await exchangeGmailCode({ code, redirectUri: gmailCallbackUrl(req) });
    // Google lets people untick the Gmail box on its consent screen.
    if (!tokens.scope.split(" ").includes(GMAIL_SCOPE)) {
      await revokeGoogleToken(tokens.accessToken);
      return fail("Gmail wasn't connected: tick the box that lets pency.ai read your email.");
    }
    if (!tokens.refreshToken) {
      return fail("Google didn't give pency.ai lasting access. Please try connecting again.");
    }
    email = await getGmailAddress(tokens.accessToken);
  } catch (err) {
    console.error("[gmail/callback]", err);
    return fail("Google sign-in failed. Please try again.");
  }

  const now = new Date();
  const values = {
    email,
    refreshTokenSealed: sealRefreshToken(tokens.refreshToken),
    status: "active",
    scanFrom: now,
    lastScanAt: null,
    lastError: null,
    watchExpiresAt: null,
    updatedAt: now,
  };
  const [conn] = await db
    .insert(gmailConnections)
    .values({ orgId: ids.orgId, userId: ids.userId, ...values })
    .onConflictDoUpdate({ target: [gmailConnections.orgId, gmailConnections.userId], set: values })
    .returning();

  try {
    await startGmailWatch(conn, tokens.accessToken);
  } catch (err) {
    // The daily scan still runs; the cron tries the watch again tomorrow.
    console.error("[gmail/callback] couldn't start Gmail notifications:", err);
  }

  logActivity({
    orgId: ids.orgId,
    actor: `user:${ids.userId}`,
    action: "gmail:connected",
    entityType: "gmail_connection",
    entityRef: conn.id,
    input: { email },
  }).catch(() => {});

  return NextResponse.redirect(settingsUrl(req, { connected: true }));
}
