import type { FetchCreateContextFnOptions } from "@trpc/server/adapters/fetch";
import { auth } from "@/lib/auth";
import { provisionOrgForUser } from "@/lib/auth/provision";
import { type MemberRole, resolvePrimaryOrg } from "@/lib/auth/resolve-org";

export type { MemberRole };

export type Context = {
  orgId: string;
  userId: string | null;
  /** The user's role in the org; null when unauthenticated / not a member. */
  role: MemberRole | null;
  /** The caller's IP address when the host reports one (Vercel does). */
  ip?: string | null;
};

export async function createContext({ req }: FetchCreateContextFnOptions): Promise<Context> {
  let userId: string | null = null;
  let sessionUser: { id: string; name?: string | null; email?: string | null } | null = null;
  try {
    const session = await auth.api.getSession({ headers: req.headers });
    if (session?.user?.id) {
      userId = session.user.id;
      sessionUser = { id: session.user.id, name: session.user.name, email: session.user.email };
    }
  } catch {}

  // Unauthenticated requests keep a harmless default; protected procedures
  // require a user anyway, so this org is never used to read data.
  let orgId = "advertout";
  let role: MemberRole | null = null;

  if (userId && sessionUser) {
    // Authenticated users resolve to THEIR OWN org — never inherit the default.
    // An empty orgId simply returns no rows, which is safe; it never leaks
    // another org's data. Resolution is deterministic (see resolvePrimaryOrg):
    // a user in multiple orgs always resolves the same one, so every page shows
    // a consistent org.
    orgId = "";
    try {
      const m = await resolvePrimaryOrg(userId);
      if (m) {
        orgId = m.orgId;
        role = m.role;
      } else {
        // New sign-up with no org yet — give them their own.
        orgId = await provisionOrgForUser(sessionUser);
        role = "owner";
      }
    } catch {
      // Keep orgId="" (empty, safe) rather than falling back to a shared org.
    }
  }

  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    null;

  return { orgId, userId, role, ip };
}
