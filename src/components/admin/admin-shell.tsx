"use client";

import { ArrowLeft, Building2, ChartLine, FileChartColumn, LogOut } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import type { AdminUser } from "@/lib/auth/require-super-admin";
import { signOut } from "@/lib/auth-client";
import { trpc } from "@/lib/trpc/client";
import a from "./admin.module.css";

type NavItem = { label: string; icon: typeof Building2 } & (
  | { href: string; badge?: "newSignups" }
  | { soon: true }
);

// Sections of the portal. Analytics becomes a link once its page exists under /admin.
const NAV: { section: string; items: NavItem[] }[] = [
  {
    section: "Customers",
    items: [{ label: "Sign-ups", icon: Building2, href: "/admin/signups", badge: "newSignups" }],
  },
  {
    section: "Insights",
    items: [
      { label: "Analytics", icon: ChartLine, soon: true },
      { label: "Reports", icon: FileChartColumn, href: "/admin/reports" },
    ],
  },
];

export function AdminShell({
  admin,
  fontClass,
  children,
}: {
  admin: AdminUser;
  fontClass: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const summary = trpc.admin.signups.summary.useQuery(undefined, { refetchInterval: 60_000 });
  const newSignups = summary.data?.statuses.new ?? 0;
  const initials = admin.name
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  return (
    <div className={`${a.portal} ${fontClass}`}>
      <aside className={a.side}>
        <div className={a.brand}>
          <span className={a.logoMark} aria-hidden="true">
            P
          </span>
          <span className={a.logoText}>pency.ai</span>
          <span className={a.adminTag}>Super admin</span>
        </div>

        <nav className={a.nav} aria-label="Admin sections">
          {NAV.map((group) => (
            <div key={group.section} className={a.navGroup}>
              <p className={a.navLabel}>{group.section}</p>
              {group.items.map((item) => {
                const Icon = item.icon;
                if ("soon" in item) {
                  return (
                    <span key={item.label} className={`${a.navItem} ${a.navSoon}`}>
                      <Icon size={17} />
                      {item.label}
                      <span className={a.soonTag}>Soon</span>
                    </span>
                  );
                }
                const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`${a.navItem} ${active ? a.navActive : ""}`}
                    aria-current={active ? "page" : undefined}
                  >
                    <Icon size={17} />
                    {item.label}
                    {item.badge === "newSignups" && newSignups > 0 && (
                      <span className={a.navCount} title={`${newSignups} new`}>
                        {newSignups}
                      </span>
                    )}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        <div className={a.sideFoot}>
          <Link href="/dashboard" className={a.backLink}>
            <ArrowLeft size={15} /> Back to pency.ai
          </Link>
          <div className={a.me}>
            <span className={a.avatar} aria-hidden="true">
              {initials || "?"}
            </span>
            <span className={a.meText}>
              <b>{admin.name}</b>
              <small>{admin.email}</small>
            </span>
            <button
              type="button"
              className={a.iconBtn}
              aria-label="Sign out"
              title="Sign out"
              onClick={async () => {
                await signOut();
                router.push("/login");
              }}
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>

      <main className={a.main}>{children}</main>
    </div>
  );
}
