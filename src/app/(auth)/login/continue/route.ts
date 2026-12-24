import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { isSuperAdmin } from "@/lib/auth/super-admin";

/**
 * Where the sign-in form sends people who didn't ask for a particular page:
 * pency.ai's super admins land in their portal, everyone else on their dashboard.
 * Decided here on the server, so the sign-in page itself never mentions /admin.
 */
export async function GET(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers }).catch(() => null);
  if (!session?.user) return NextResponse.redirect(new URL("/login", req.url));
  const dest = (await isSuperAdmin(session.user.id)) ? "/admin" : "/dashboard";
  return NextResponse.redirect(new URL(dest, req.url));
}
