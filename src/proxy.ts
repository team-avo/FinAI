import { type NextRequest, NextResponse } from "next/server";

// Paths that never require auth
const PUBLIC_PATHS = [
  "/login",
  // Self sign-up; the page signs people in partway through and checks that itself.
  "/signup",
  "/explainer",
  "/privacy",
  "/invite",
  "/api/auth",
  "/api/trpc",
  "/api/whatsapp",
  "/api/email/inbound",
  // Gmail's new-email notices from Google Pub/Sub; the route checks its own token.
  "/api/gmail/push",
  "/api/cron",
  "/api/ocr",
  "/api/ai",
];

export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Always pass through static assets and public API routes
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/favicon") ||
    PUBLIC_PATHS.some((p) => pathname.startsWith(p))
  ) {
    return NextResponse.next();
  }

  // Skip auth enforcement when DATABASE_URL not set (local dev without infra)
  if (!process.env.DATABASE_URL) {
    return NextResponse.next();
  }

  // Check for Better Auth session cookies (both secure and non-secure variants)
  const sessionCookie =
    req.cookies.get("better-auth.session_token") ??
    req.cookies.get("__Secure-better-auth.session_token");

  if (!sessionCookie?.value) {
    // Allow unauthenticated users to see the marketing page at /
    if (pathname === "/") return NextResponse.next();

    const loginUrl = new URL("/login", req.url);
    loginUrl.searchParams.set("callbackUrl", pathname);
    return NextResponse.redirect(loginUrl);
  }

  // Only the customer portal's pages are open: Home, Approvals, Settings and
  // the read-only views of the books (clients, invoices, payments, bills,
  // bank, journals, reports, FinAI's activity). The marketing root and the older feature pages
  // (new-invoice forms, contacts, items…) bounce to the dashboard. API routes
  // (/api/*) are never redirected — they're the app's data plane (tRPC, the
  // invoice-PDF route, Zoho connect/callback, etc.).
  if (!pathname.startsWith("/api") && !isPortalPage(pathname)) {
    return NextResponse.redirect(new URL("/dashboard", req.url));
  }

  return NextResponse.next();
}

// Pages open exactly; sections also open their sub-pages (/clients/abc).
const PORTAL_PAGES = new Set([
  "/dashboard",
  "/invoices",
  "/payments",
  "/expenses",
  "/reports",
  "/activity",
  "/journals",
  "/journals/new",
  "/bank",
]);
// /admin is the FinAI team's portal; its pages check super-admin access
// themselves and show everyone else a 404.
const PORTAL_SECTIONS = ["/approvals", "/settings", "/clients", "/admin"];

// One invoice (/invoices/123), but not the older new-invoice form.
const INVOICE_PAGE = /^\/invoices\/(?!new$)[^/]+$/;

export function isPortalPage(pathname: string): boolean {
  return (
    PORTAL_PAGES.has(pathname) ||
    PORTAL_SECTIONS.some((s) => pathname === s || pathname.startsWith(`${s}/`)) ||
    INVOICE_PAGE.test(pathname)
  );
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|.*\\..*).*)"],
};
