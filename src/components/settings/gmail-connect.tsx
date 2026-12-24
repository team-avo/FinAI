"use client";

import { Inbox, RefreshCw } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { ShimmerSkeleton } from "@/components/effects/shimmer-skeleton";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { trpc } from "@/lib/trpc/client";

/** What happened to a bill found in Gmail, in a word. */
const STATUS: Record<string, { label: string; variant: BadgeProps["variant"] }> = {
  alerted: { label: "Sent to WhatsApp", variant: "accent" },
  recorded: { label: "Added to Zoho", variant: "positive" },
  discarded: { label: "Discarded", variant: "default" },
  needs_manual: { label: "Add by hand", variant: "warning" },
};

const when = (d: Date | string | null) =>
  d
    ? new Date(d).toLocaleString("en-IN", {
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
      })
    : "not yet";

/**
 * Settings → Integrations: connect your own Gmail so pency.ai finds vendor
 * invoices as they arrive, without forwarding (src/lib/gmail/).
 */
export function GmailConnectCard() {
  const utils = trpc.useUtils();
  const status = trpc.gmail.status.useQuery();
  const refresh = () => utils.gmail.status.invalidate();
  const scan = trpc.gmail.scanNow.useMutation({
    onSuccess: (r) => {
      refresh();
      if (r.recent) toast.info("Gmail was just checked. Try again in a minute.");
      else if (r.found && r.more)
        toast.success(
          `Found ${r.found} bill${r.found === 1 ? "" : "s"} so far: check WhatsApp. Click again for more.`,
        );
      else if (r.found)
        toast.success(`Found ${r.found} bill${r.found === 1 ? "" : "s"}: check WhatsApp`);
      else toast.success("Checked: no new bills");
    },
    onError: (e) => toast.error(e.message),
  });
  const disconnect = trpc.gmail.disconnect.useMutation({
    onSuccess: () => {
      toast.success("Gmail disconnected");
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });

  // The result of the Google sign-in, once.
  const params = useSearchParams();
  const shown = useRef(false);
  useEffect(() => {
    if (shown.current) return;
    const error = params.get("gmail_error");
    if (params.get("gmail_connected") === "1") toast.success("Gmail connected");
    else if (error) toast.error(error);
    else return;
    shown.current = true;
  }, [params]);

  const data = status.data;
  const mine = data?.mine;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Inbox className="h-4 w-4" />
          Find bills in Gmail
          {mine?.status === "active" && <Badge variant="positive">Connected</Badge>}
          {mine?.status === "reconnect" && <Badge variant="warning">Connect again</Badge>}
        </CardTitle>
        <CardDescription>
          Connect your Gmail and pency.ai finds vendor invoices as they arrive, with no forwarding. It
          opens only emails that look like bills (an invoice PDF or photo, or invoice, receipt or
          bill in the subject), and asks on WhatsApp before adding anything to Zoho Books. pency.ai
          can't send, change or delete your email.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {status.isLoading || !data ? (
          <ShimmerSkeleton className="h-20 rounded" />
        ) : !data.configured ? (
          <p className="text-[13px] text-fg-muted">
            Connecting Gmail isn't set up on this deployment yet.
          </p>
        ) : !data.canConnect ? (
          <p className="text-[13px] text-fg-muted">
            Only owners and accountants can connect Gmail.
          </p>
        ) : !mine || mine.status !== "active" ? (
          <div className="space-y-3">
            {mine?.status === "reconnect" && (
              <p className="text-[13px] text-warning">
                Google stopped pency.ai's access to {mine.email}, so bills there aren't being found.
                Connect it again.
              </p>
            )}
            <Button size="sm" asChild>
              <a href="/api/gmail/connect">
                <Inbox className="h-3.5 w-3.5" />
                {mine ? "Connect Gmail again" : "Connect Gmail"}
              </a>
            </Button>
            <p className="text-[12px] text-fg-muted">
              During the pilot, Google shows a "Google hasn't verified this app" screen. To
              continue, click Advanced, then Go to pency.ai. Only email that arrives after you connect
              is looked at.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-[13px] text-fg">
              Finding bills in <span className="font-mono">{mine.email}</span>, in email received
              since {when(mine.connectedAt)}.
            </p>
            <p className="text-[12px] text-fg-muted">
              {data.instant
                ? "New email is checked as it arrives"
                : "New email is checked once a day, or when you click Check now"}
              . Last checked: {when(mine.lastScanAt)}.
              {mine.lastError ? ` Last problem: ${mine.lastError}` : ""}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => scan.mutate()} disabled={scan.isPending}>
                <RefreshCw className={`h-3.5 w-3.5 ${scan.isPending ? "animate-spin" : ""}`} />
                {scan.isPending ? "Checking…" : "Check now"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => disconnect.mutate()}
                disabled={disconnect.isPending}
              >
                Disconnect
              </Button>
            </div>
          </div>
        )}

        {data?.found.length ? (
          <div className="space-y-2 border-t border-border pt-4">
            <p className="text-[13px] font-medium text-fg">Latest bills found in Gmail</p>
            <ul className="space-y-1.5">
              {data.found.map((f) => {
                const s = STATUS[f.status] ?? { label: f.status, variant: "default" as const };
                return (
                  <li key={f.id} className="flex items-center justify-between gap-3 text-[12px]">
                    <span className="truncate text-fg">{f.subject ?? "(no subject)"}</span>
                    <span className="flex shrink-0 items-center gap-2 text-fg-muted">
                      {when(f.receivedAt)}
                      <Badge variant={s.variant}>{s.label}</Badge>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        {data?.others.length ? (
          <p className="text-[12px] text-fg-muted">
            Also connected:{" "}
            {data.others.map((o) => `${o.name ? `${o.name} ` : ""}(${o.email})`).join(", ")}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
