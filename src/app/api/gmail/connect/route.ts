import { type NextRequest, NextResponse } from "next/server";
import { createOAuthState } from "@/lib/auth/oauth-state";
import { getSessionOrg } from "@/lib/auth/session-org";
import { gmailAuthorizationUrl, googleConfigured } from "@/lib/gmail/google";
import { appBaseUrl, gmailCallbackUrl, settingsUrl } from "@/lib/gmail/urls";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Settings → Integrations → Connect Gmail: send the person to Google to let
 * pency.ai read their Gmail for bills. The callback is /api/gmail/callback.
 */
export async function GET(req: NextRequest) {
  const sess = await getSessionOrg(req);
  if (!sess) {
    return NextResponse.redirect(`${appBaseUrl(req)}/login?redirect=/settings?tab=integrations`);
  }
  // Bills found in Gmail are queued for approval: not for read-only members.
  if (sess.role === "viewer") {
    return NextResponse.redirect(
      settingsUrl(req, { error: "Only owners and accountants can connect Gmail." }),
    );
  }
  if (!googleConfigured()) {
    console.error("[gmail/connect] GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set on server");
    return NextResponse.redirect(
      settingsUrl(req, {
        error: "Gmail isn't set up on this server yet. Please contact pency.ai support.",
      }),
    );
  }

  const state = createOAuthState({ userId: sess.userId, orgId: sess.orgId }, "gmail");
  return NextResponse.redirect(
    gmailAuthorizationUrl({ state, redirectUri: gmailCallbackUrl(req) }),
  );
}
