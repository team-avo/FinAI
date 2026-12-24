import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { auth } from "@/lib/auth";
import { isSuperAdmin } from "./super-admin";

export type AdminUser = { id: string; name: string; email: string };

const currentAdmin = cache(async (): Promise<AdminUser | "signed-out" | "not-admin"> => {
  let session: Awaited<ReturnType<typeof auth.api.getSession>> = null;
  try {
    session = await auth.api.getSession({ headers: await headers() });
  } catch {
    // No database or a bad cookie: treat as signed out.
  }
  if (!session?.user) return "signed-out";
  if (!(await isSuperAdmin(session.user.id))) return "not-admin";
  return { id: session.user.id, name: session.user.name, email: session.user.email };
});

/**
 * Call at the top of every /admin page and layout. Signed-out visitors are sent
 * to sign in; signed-in people who aren't super admins get a plain 404, so the
 * portal's existence isn't revealed. The admin API checks again on every call.
 */
export async function requireSuperAdmin(path: string): Promise<AdminUser> {
  const result = await currentAdmin();
  if (result === "signed-out") redirect(`/login?callbackUrl=${encodeURIComponent(path)}`);
  if (result === "not-admin") notFound();
  return result;
}

/**
 * Titles for /admin pages, given only to super admins: Next.js still sends a
 * page's metadata with the 404, so anyone else would see the portal named in
 * the tab title.
 */
export async function adminMetadata(title?: string): Promise<Metadata> {
  const robots = { index: false, follow: false };
  if (typeof (await currentAdmin()) === "string") return { robots };
  return {
    title: title ?? { default: "Super admin", template: "%s · pency.ai super admin" },
    robots,
  };
}
