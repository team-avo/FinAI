import { auth } from "@/lib/auth";
import { provisionOrgForUser } from "./provision";
import { type MemberRole, resolvePrimaryOrg } from "./resolve-org";

/**
 * Resolve the authenticated user's org for a raw API-route Request — the
 * route-handler equivalent of the tRPC context. Returns null when there's no
 * valid session. Mirrors context.ts: a user always resolves to THEIR own org
 * (provisioning one if needed), never a shared default.
 *
 * Unlike tRPC, route handlers have no central read-only guard: one that changes
 * data must refuse `role === "viewer"` itself.
 */
export async function getSessionOrg(
  req: Request,
): Promise<{ userId: string; orgId: string; role: MemberRole } | null> {
  let user: { id: string; name?: string | null; email?: string | null } | null = null;
  try {
    const session = await auth.api.getSession({ headers: req.headers });
    if (session?.user?.id) {
      user = { id: session.user.id, name: session.user.name, email: session.user.email };
    }
  } catch {
    return null;
  }
  if (!user) return null;

  // Deterministic primary-org resolution (see resolvePrimaryOrg) — the same org
  // the tRPC context resolves, so route handlers and the app never disagree.
  const m = await resolvePrimaryOrg(user.id);
  if (m) return { userId: user.id, orgId: m.orgId, role: m.role };
  // New sign-up with no org yet — they own the one we give them.
  return { userId: user.id, orgId: await provisionOrgForUser(user), role: "owner" };
}
