import { createHmac, randomBytes } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { getSessionOrg } from "@/lib/auth/session-org";
import { buildAuthorizationUrl } from "@/lib/zoho/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function appBaseUrl(req: NextRequest) {
  return process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") ?? new URL(req.url).origin;
}

function signState(payload: string) {
  const secret = process.env.BETTER_AUTH_SECRET ?? "dev-secret-change-before-production";
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

/**
 * Start the Zoho OAuth flow.
 *
 * Requires an authenticated pency.ai session (we need to know which user to
 * attribute the connection to). Builds a signed `state` so the callback can
 * verify the redirect came from us and trust the embedded userId/orgId.
 */
export async function GET(req: NextRequest) {
  const sess = await getSessionOrg(req);
  if (!sess) {
    const loginUrl = `${appBaseUrl(req)}/login?redirect=/settings?tab=integrations`;
    return NextResponse.redirect(loginUrl);
  }

  if (!process.env.ZOHO_CLIENT_ID || !process.env.ZOHO_CLIENT_SECRET) {
    // Send the person back to Settings with a message they can act on, not a
    // raw JSON error. The missing key names go to the server log for us.
    console.error("[zoho/connect] ZOHO_CLIENT_ID / ZOHO_CLIENT_SECRET not set on server");
    const url = new URL(`${appBaseUrl(req)}/settings`);
    url.searchParams.set("tab", "integrations");
    url.searchParams.set(
      "zoho_error",
      "Zoho Books isn't set up on this server yet. Please contact pency.ai support.",
    );
    return NextResponse.redirect(url);
  }

  const nonce = randomBytes(16).toString("hex");
  const payload = JSON.stringify({ userId: sess.userId, orgId: sess.orgId, nonce, ts: Date.now() });
  const payloadB64 = Buffer.from(payload).toString("base64url");
  const sig = signState(payloadB64);
  const state = `${payloadB64}.${sig}`;

  const redirectUri = `${appBaseUrl(req)}/api/zoho/callback`;
  const authUrl = buildAuthorizationUrl({ state, redirectUri });

  return NextResponse.redirect(authUrl);
}
