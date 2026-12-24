import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { resolvePrimaryOrg } from "@/lib/auth/resolve-org";
import { openSignup } from "@/lib/signup/company";
import { PLAN_IDS } from "@/lib/signups/rules";
import { SignupFlow } from "./signup-flow";

export const metadata: Metadata = {
  title: "Sign up",
};

type Search = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Self sign-up: name, email and WhatsApp number (confirmed with a code), then
 * the business, the accounting software and a password. Someone signed in
 * with a sign-up still open carries on from their step; anyone else signed in
 * goes to their dashboard.
 */
export default async function SignupPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const session = await auth.api.getSession({ headers: await headers() });

  let signedIn = false;
  if (session?.user?.id) {
    const membership = await resolvePrimaryOrg(session.user.id);
    const open = membership?.role === "owner" ? await openSignup(membership.orgId) : null;
    if (!open) redirect("/login/continue");
    signedIn = true;
  }

  const plan = one(sp.plan);
  const zoho = one(sp.zoho);
  return (
    <SignupFlow
      start={{
        signedIn,
        plan: (PLAN_IDS as readonly string[]).includes(plan ?? "")
          ? (plan as (typeof PLAN_IDS)[number])
          : undefined,
        signInOnly: !signedIn && one(sp.mode) === "signin",
        zoho: zoho === "connected" || zoho === "failed" || zoho === "no_books" ? zoho : null,
      }}
    />
  );
}
