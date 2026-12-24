"use client";

import { MessageSquare } from "lucide-react";
import { usePathname } from "next/navigation";
import { CommandPalette } from "@/components/command-palette";
import { UserMenu } from "@/components/dashboard/user-menu";
import { Button } from "@/components/ui/button";

const ROUTE_LABELS: Record<string, string> = {
  "/": "Dashboard",
  "/dashboard": "Home",
  "/clients": "Clients",
  "/invoices": "Invoices",
  "/payments": "Payments received",
  "/expenses": "Bills & expenses",
  "/reports": "Reports",
  "/settings": "Settings",
  "/activity": "pency.ai activity",
  "/approvals": "Approvals",
};

function getBreadcrumb(pathname: string): string {
  const base = `/${pathname.split("/")[1]}`;
  return ROUTE_LABELS[base] ?? "pency.ai";
}

export function Topbar({ onOpenChat }: { onOpenChat?: () => void }) {
  const pathname = usePathname();

  return (
    <header className="fixed top-0 left-[var(--sidebar-w)] right-0 transition-[left] duration-200 z-30 h-11 border-b border-border bg-bg/80 backdrop-blur-md flex items-center px-4 gap-3">
      <span className="text-[13px] font-medium text-fg">{getBreadcrumb(pathname)}</span>

      <div className="ml-auto flex items-center gap-2">
        <CommandPalette />

        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onOpenChat}
          className="text-fg-muted hover:text-accent"
          title="Open AI Chat (⌘K)"
        >
          <MessageSquare className="h-4 w-4" />
        </Button>

        <UserMenu />
      </div>
    </header>
  );
}
