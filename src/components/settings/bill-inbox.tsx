"use client";

import { Copy, Mail, Plus, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ShimmerSkeleton } from "@/components/effects/shimmer-skeleton";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { trpc } from "@/lib/trpc/client";

/** What happened to a forwarded email, in a word. */
const STATUS: Record<string, { label: string; variant: BadgeProps["variant"] }> = {
  received: { label: "Reading", variant: "info" },
  alerted: { label: "Sent to WhatsApp", variant: "accent" },
  recorded: { label: "Added to Zoho", variant: "positive" },
  discarded: { label: "Discarded", variant: "default" },
  duplicate: { label: "Duplicate", variant: "default" },
  needs_manual: { label: "Add by hand", variant: "warning" },
  no_invoice: { label: "No invoice found", variant: "warning" },
  sender_not_allowed: { label: "Sender not allowed", variant: "negative" },
  forwarding_code: { label: "Gmail code", variant: "info" },
  failed: { label: "Failed", variant: "negative" },
};

/**
 * Settings → Integrations: the company's address for forwarding vendor
 * invoices, who may forward to it, and what happened to the latest emails.
 */
export function BillInboxCard() {
  const utils = trpc.useUtils();
  const status = trpc.billInbox.status.useQuery();
  const [sender, setSender] = useState("");
  const refresh = () => utils.billInbox.status.invalidate();

  const enable = trpc.billInbox.enable.useMutation({
    onSuccess: refresh,
    onError: (e) => toast.error(e.message),
  });
  const addSender = trpc.billInbox.addSender.useMutation({
    onSuccess: (r) => {
      toast.success(`${r.pattern} can now forward invoices`);
      setSender("");
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const removeSender = trpc.billInbox.removeSender.useMutation({
    onSuccess: refresh,
    onError: (e) => toast.error(e.message),
  });

  const copy = (text: string) =>
    navigator.clipboard
      ?.writeText(text)
      .then(() => toast.success("Address copied"))
      .catch(() => toast.error("Couldn't copy the address"));

  const data = status.data;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Mail className="h-4 w-4" />
          Forward invoices by email
        </CardTitle>
        <CardDescription>
          Forward a vendor's invoice email to your company's pency.ai address. pency.ai reads the PDF,
          checks the GST, and asks on WhatsApp whether to add it to your books. Say YES and it goes
          into Zoho Books as a bill, with the invoice attached.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {status.isLoading ? (
          <ShimmerSkeleton className="h-24 rounded" />
        ) : !data?.canManage ? (
          <p className="text-[13px] text-fg-muted">
            Only owners and accountants can set up invoice forwarding.
          </p>
        ) : !data.configured ? (
          <p className="text-[13px] text-fg-muted">
            Receiving email isn't set up on this deployment yet.
          </p>
        ) : !data.address ? (
          <Button size="sm" onClick={() => enable.mutate()} disabled={enable.isPending}>
            <Mail className="h-3.5 w-3.5" />
            Get our forwarding address
          </Button>
        ) : (
          <>
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <code className="rounded border border-border bg-bg-muted/30 px-2 py-1 font-mono text-[13px] text-fg">
                  {data.address}
                </code>
                <Button size="sm" variant="outline" onClick={() => copy(data.address ?? "")}>
                  <Copy className="h-3 w-3" />
                  Copy
                </Button>
              </div>
              <p className="text-[12px] text-fg-muted">
                Forward invoices here by hand, or set a Gmail filter to forward them automatically.
                Gmail first sends a confirmation code: it shows up below and on WhatsApp. The YES /
                NO goes to the forwarder's WhatsApp if it's linked with full access, otherwise to
                every number with full access.
              </p>
            </div>

            <div className="space-y-2">
              <Label>Who can forward</Label>
              <p className="text-[12px] text-fg-muted">
                Everyone on the team, from the email they sign in with
                {data.memberEmails.length ? ` (${data.memberEmails.join(", ")})` : ""}. Add other
                addresses, or your company's domain to allow all of it. Email from anyone else is
                ignored.
              </p>
              <div className="flex flex-wrap gap-2">
                {data.rules.map((r) => (
                  <Badge key={r.id} variant="default" className="gap-1 pr-1">
                    <span className="font-mono">{r.pattern}</span>
                    <button
                      type="button"
                      aria-label={`Stop allowing ${r.pattern}`}
                      className="rounded p-0.5 hover:bg-bg-muted"
                      disabled={removeSender.isPending}
                      onClick={() => removeSender.mutate({ id: r.id })}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </Badge>
                ))}
              </div>
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (sender.trim()) addSender.mutate({ sender });
                }}
              >
                <Input
                  value={sender}
                  onChange={(e) => setSender(e.target.value)}
                  placeholder="accounts@gmail.com or acme.in"
                  className="w-72"
                />
                <Button type="submit" size="sm" variant="secondary" disabled={addSender.isPending}>
                  <Plus className="h-3.5 w-3.5" />
                  Allow
                </Button>
              </form>
            </div>

            {data.recent.length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Received</TableHead>
                    <TableHead>From</TableHead>
                    <TableHead>Subject</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.recent.map((r) => {
                    const s = STATUS[r.status] ?? { label: r.status, variant: "default" };
                    return (
                      <TableRow key={r.id}>
                        <TableCell className="whitespace-nowrap text-fg-muted">
                          {new Date(r.receivedAt).toLocaleString()}
                        </TableCell>
                        <TableCell className="font-mono text-[12px]">{r.from}</TableCell>
                        <TableCell className="max-w-64 truncate">{r.subject ?? "—"}</TableCell>
                        <TableCell>
                          <Badge variant={s.variant}>{s.label}</Badge>
                          {r.detail && (
                            <div className="mt-1 text-[11px] text-fg-muted">{r.detail}</div>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
