import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { auth } from "@/lib/auth";
import { resolvePrimaryOrg } from "@/lib/auth/resolve-org";
import { openSignup } from "@/lib/signup/company";

/**
 * The signed-in app. An owner who started signing up at /signup and hasn't
 * set a password yet goes back there to finish; everyone else sees the app.
 * (proxy.ts already sent anyone without a session to /login.)
 */
export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (session?.user?.id) {
    const membership = await resolvePrimaryOrg(session.user.id);
    if (membership?.role === "owner" && (await openSignup(membership.orgId))) redirect("/signup");
  }
  return <DashboardShell>{children}</DashboardShell>;
}
