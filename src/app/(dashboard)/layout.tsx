"use client";

import { type CSSProperties, useCallback, useEffect, useState } from "react";
import { ChatDock } from "@/components/ai/chat-dock";
import { Sidebar } from "@/components/dashboard/sidebar";
import { Topbar } from "@/components/dashboard/topbar";

const STORAGE_KEY = "finai.sidebar";

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const [chatOpen, setChatOpen] = useState(false);
  // The menu shows labels on wider screens (and remembers if you collapse it);
  // on phones it is always the narrow icon rail.
  const [collapsed, setCollapsed] = useState(false);
  const [narrow, setNarrow] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const sync = () => setNarrow(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    const saved = window.localStorage.getItem(STORAGE_KEY);
    setCollapsed(saved ? saved === "collapsed" : window.innerWidth < 1100);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const toggle = useCallback(() => {
    setCollapsed((c) => {
      window.localStorage.setItem(STORAGE_KEY, c ? "expanded" : "collapsed");
      return !c;
    });
  }, []);

  const isCollapsed = narrow || collapsed;

  return (
    <div
      className="flex h-screen overflow-hidden bg-bg text-fg"
      style={{ "--sidebar-w": isCollapsed ? "56px" : "224px" } as CSSProperties}
    >
      <Sidebar collapsed={isCollapsed} canToggle={!narrow} onToggle={toggle} />

      <div className="ml-[var(--sidebar-w)] flex min-w-0 flex-1 flex-col transition-[margin] duration-200">
        <Topbar onOpenChat={() => setChatOpen(true)} />

        <main className="flex-1 overflow-auto pt-11">
          <div className="p-5 md:p-6">{children}</div>
        </main>
      </div>

      <ChatDock open={chatOpen} onClose={() => setChatOpen(false)} />
    </div>
  );
}
