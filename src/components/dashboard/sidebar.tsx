"use client";

import {
  BarChart3,
  BookOpen,
  ClipboardCheck,
  FileText,
  House,
  Landmark,
  type LucideIcon,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  Settings,
  ShieldCheck,
  Sparkles,
  Users,
  Wallet,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ThemeSwitch } from "@/components/dashboard/theme-switch";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { trpc } from "@/lib/trpc/client";
import { cn } from "@/lib/utils";

type NavItem = { href: string; icon: LucideIcon; label: string; badge?: "approvals" };

// The customer portal. Everything here reads the company's books (Zoho Books
// when connected, else what pency.ai recorded); new bills and invoices still come
// in through WhatsApp and wait in Approvals.
const SECTIONS: { title: string | null; items: NavItem[] }[] = [
  {
    title: null,
    items: [
      { href: "/dashboard", icon: House, label: "Home" },
      { href: "/approvals", icon: ClipboardCheck, label: "Approvals", badge: "approvals" },
      { href: "/activity", icon: Sparkles, label: "pency.ai activity" },
    ],
  },
  {
    title: "Sales",
    items: [
      { href: "/clients", icon: Users, label: "Clients" },
      { href: "/invoices", icon: FileText, label: "Invoices" },
      { href: "/payments", icon: Wallet, label: "Payments received" },
    ],
  },
  {
    title: "Purchases",
    items: [{ href: "/expenses", icon: Receipt, label: "Bills & expenses" }],
  },
  {
    title: "Books",
    items: [
      { href: "/bank", icon: Landmark, label: "Bank" },
      { href: "/journals", icon: BookOpen, label: "Journals" },
    ],
  },
  {
    title: "Insights",
    items: [{ href: "/reports", icon: BarChart3, label: "Reports" }],
  },
];

const isActive = (pathname: string, href: string) =>
  pathname === href || pathname.startsWith(`${href}/`);

export function Sidebar({
  collapsed,
  canToggle,
  onToggle,
}: {
  collapsed: boolean;
  canToggle: boolean;
  onToggle: () => void;
}) {
  const pathname = usePathname();
  // Only the pency.ai team's super admins see the link to the admin portal.
  const access = trpc.admin.access.useQuery(undefined, { staleTime: 5 * 60_000 });
  const overview = trpc.home.overview.useQuery(undefined, { staleTime: 60_000, retry: false });
  const pending = overview.data?.approvals.pending ?? 0;

  return (
    <TooltipProvider delayDuration={200}>
      <nav
        aria-label="Main"
        className="fixed left-0 top-0 z-40 flex h-full w-[var(--sidebar-w)] flex-col border-r border-border bg-bg transition-[width] duration-200"
      >
        {/* Logo: the same green "Fi" mark as the landing page. */}
        <Link
          href="/dashboard"
          aria-label="pency.ai home"
          className={cn(
            "flex h-14 shrink-0 items-center gap-2.5",
            collapsed ? "justify-center" : "px-4",
          )}
        >
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-[linear-gradient(135deg,#25d366,#00a884)] text-[12.5px] font-extrabold text-[#04210f] shadow-[0_0_18px_-4px_rgba(37,211,102,0.7)]">
            P
          </span>
          {!collapsed && (
            <span className="text-[17px] font-extrabold tracking-tight text-fg">pency.ai</span>
          )}
        </Link>

        <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-2 pb-3 pt-1">
          {SECTIONS.map((section) => (
            <div key={section.title ?? "main"} className="flex flex-col gap-0.5">
              {section.title &&
                (collapsed ? (
                  <div className="mx-auto mb-1 h-px w-6 bg-border" aria-hidden />
                ) : (
                  <p className="px-2.5 pb-1 font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-fg-subtle">
                    {section.title}
                  </p>
                ))}
              {section.items.map((item) => (
                <SidebarItem
                  key={item.href}
                  item={item}
                  collapsed={collapsed}
                  active={isActive(pathname, item.href)}
                  count={item.badge === "approvals" ? pending : 0}
                />
              ))}
            </div>
          ))}
        </div>

        <div className="flex flex-col gap-0.5 border-t border-border px-2 py-2">
          <ThemeSwitch collapsed={collapsed} />
          <SidebarItem
            item={{ href: "/settings", icon: Settings, label: "Settings" }}
            collapsed={collapsed}
            active={isActive(pathname, "/settings")}
          />
          {access.data?.isSuperAdmin && (
            <SidebarItem
              item={{ href: "/admin", icon: ShieldCheck, label: "Super admin" }}
              collapsed={collapsed}
              active={false}
            />
          )}
          {canToggle && (
            <button
              type="button"
              onClick={onToggle}
              aria-label={collapsed ? "Expand menu" : "Collapse menu"}
              title={collapsed ? "Expand menu" : "Collapse menu"}
              className={cn(
                "flex h-9 items-center gap-2.5 rounded-lg text-[13px] text-fg-subtle hover:bg-bg-elevated hover:text-fg",
                collapsed ? "justify-center" : "px-2.5",
              )}
            >
              {collapsed ? (
                <PanelLeftOpen className="h-4 w-4" />
              ) : (
                <PanelLeftClose className="h-4 w-4" />
              )}
              {!collapsed && "Collapse"}
            </button>
          )}
        </div>
      </nav>
    </TooltipProvider>
  );
}

function SidebarItem({
  item,
  collapsed,
  active,
  count = 0,
}: {
  item: NavItem;
  collapsed: boolean;
  active: boolean;
  count?: number;
}) {
  const Icon = item.icon;
  const link = (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      aria-label={collapsed ? (count ? `${item.label}, ${count} waiting` : item.label) : undefined}
      className={cn(
        "relative flex h-9 items-center gap-2.5 rounded-lg text-[13.5px] font-medium transition-colors",
        collapsed ? "justify-center" : "px-2.5",
        active ? "bg-brand/10 text-brand" : "text-fg-muted hover:bg-bg-elevated hover:text-fg",
      )}
    >
      {active && <span className="absolute -left-2 h-5 w-0.5 rounded-r bg-brand" aria-hidden />}
      <Icon className="h-4 w-4 shrink-0" />
      {!collapsed && <span className="truncate">{item.label}</span>}
      {count > 0 &&
        (collapsed ? (
          <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-brand" aria-hidden />
        ) : (
          <span className="ml-auto rounded-full bg-brand px-1.5 text-[11px] font-bold leading-[18px] text-brand-fg tabular-nums">
            {count}
            <span className="sr-only"> waiting</span>
          </span>
        ))}
    </Link>
  );
  if (!collapsed) return link;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">
        {item.label}
        {count > 0 && ` · ${count} waiting`}
      </TooltipContent>
    </Tooltip>
  );
}
