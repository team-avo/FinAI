"use client";

import {
  AlertTriangle,
  BarChart3,
  ClipboardCheck,
  FileText,
  type LucideIcon,
  Receipt,
  Settings2,
  Sparkles,
  Users,
} from "lucide-react";
import { useMemo, useState } from "react";
import { type ActivityKind, type ActivityLine, describeActivity } from "@/lib/portal/activity";
import { trpc } from "@/lib/trpc/client";
import { cn } from "@/lib/utils";
import {
  Card,
  EmptyState,
  LoadError,
  Page,
  PageHeader,
  PageSkeleton,
  Segmented,
  StatTile,
  useSignedOutRedirect,
} from "./ui";

export const KIND_ICON: Record<ActivityKind, LucideIcon> = {
  invoice: FileText,
  bill: Receipt,
  approval: ClipboardCheck,
  team: Users,
  insight: BarChart3,
  setup: Settings2,
  other: Sparkles,
};

type Filter = "all" | "invoice" | "bill" | "approval" | "other";

export function useActivity(limit: number) {
  const q = trpc.activity.list.useQuery(
    { limit },
    { staleTime: 60_000, retry: (n, e) => e.data?.code !== "UNAUTHORIZED" && n < 2 },
  );
  useSignedOutRedirect(q.error?.data?.code);
  const lines = useMemo(() => (q.data ?? []).map(describeActivity), [q.data]);
  return { ...q, lines };
}

const TIME = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
const DAY = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long" });

function dayLabel(d: Date) {
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return DAY.format(d);
}

/** One activity line, as on Home and the Activity page. */
export function ActivityItem({
  line,
  showTime = true,
}: {
  line: ActivityLine;
  showTime?: boolean;
}) {
  const Icon = line.ok ? KIND_ICON[line.kind] : AlertTriangle;
  return (
    <li className="flex gap-3 py-2.5">
      <span
        className={cn(
          "mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg",
          line.ok ? "bg-brand/10 text-brand" : "bg-negative/10 text-negative",
        )}
      >
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] text-fg">{line.title}</p>
        <p className="truncate text-[12px] text-fg-subtle">
          {[line.detail, line.source, showTime ? TIME.format(new Date(line.at)) : null]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
    </li>
  );
}

export function ActivityView() {
  const { lines, error, isLoading } = useActivity(200);
  const [filter, setFilter] = useState<Filter>("all");

  if (error) return <LoadError what="activity" />;
  if (isLoading) return <PageSkeleton label="activity" />;

  const match = (l: ActivityLine) =>
    filter === "all" ||
    l.kind === filter ||
    (filter === "other" && !["invoice", "bill", "approval"].includes(l.kind));
  const shown = lines.filter(match);
  const groups: { day: string; items: ActivityLine[] }[] = [];
  for (const l of shown) {
    const day = dayLabel(new Date(l.at));
    const g = groups.at(-1);
    if (g?.day === day) g.items.push(l);
    else groups.push({ day, items: [l] });
  }

  const weekAgo = Date.now() - 7 * 86_400_000;
  const week = lines.filter((l) => new Date(l.at).getTime() >= weekAgo);
  const count = (k: ActivityKind) => week.filter((l) => l.kind === k).length;
  const done = (k: "invoice" | "bill") => week.filter((l) => l.counts === k).length;
  const failed = week.filter((l) => !l.ok).length;

  return (
    <Page>
      <PageHeader
        eyebrow="Overview"
        title="pency.ai activity"
        description="Everything pency.ai did for your company, on WhatsApp, on the web and on its own."
      />

      <section
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        aria-label="Last 7 days"
      >
        <StatTile label="Invoices drafted, last 7 days" value={done("invoice")} icon={FileText} />
        <StatTile label="Bills recorded, last 7 days" value={done("bill")} icon={Receipt} />
        <StatTile label="Approvals, last 7 days" value={count("approval")} icon={ClipboardCheck} />
        <StatTile
          label="Needs attention"
          value={failed}
          sub={failed ? "Something didn’t go through" : "All went through"}
          tone={failed ? "warn" : "default"}
          icon={AlertTriangle}
        />
      </section>

      <Card>
        <div className="mb-2">
          <Segmented
            label="Show"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "Everything" },
              { value: "invoice", label: "Invoices" },
              { value: "bill", label: "Bills" },
              { value: "approval", label: "Approvals" },
              { value: "other", label: "Team & insights" },
            ]}
          />
        </div>
        {lines.length === 0 ? (
          <EmptyState
            icon={Sparkles}
            title="Nothing yet"
            body="When pency.ai drafts an invoice, records a bill or sends you a briefing, it shows up here."
          />
        ) : shown.length === 0 ? (
          <p className="py-10 text-center text-[13px] text-fg-muted">Nothing of this kind yet.</p>
        ) : (
          groups.map((g) => (
            <section key={g.day} aria-label={g.day} className="mt-3">
              <h2 className="font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-fg-subtle">
                {g.day}
              </h2>
              <ul className="divide-y divide-border/70">
                {g.items.map((l) => (
                  <ActivityItem key={l.id} line={l} />
                ))}
              </ul>
            </section>
          ))
        )}
      </Card>
    </Page>
  );
}
