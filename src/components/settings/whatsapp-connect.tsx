"use client";

import { Copy, ExternalLink, MessageCircle, Smartphone, UserPlus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ShimmerSkeleton } from "@/components/effects/shimmer-skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { trpc } from "@/lib/trpc/client";

type Access = "full" | "expenses";
const ACCESS_LABEL: Record<Access, string> = {
  full: "Full: invoices, clients, bank P&L, expenses",
  expenses: "Expenses: bills and invoice look-ups",
};

interface CreatedCode {
  code: string;
  expiresAt: Date;
  link: string;
  /** What WhatsApp fills in: who they are, the company's details and plan, and the code. */
  message: string;
  qr: string;
  canInvoice: boolean;
  forTeammate: boolean;
}

/**
 * Settings → Integrations: link a phone to this company on pency.ai's WhatsApp.
 * A one-time code goes into a wa.me link and QR code; sending the pre-filled
 * message with the code from the phone proves it's theirs and links it. The
 * code can also be typed into the chat by hand.
 */
export function WhatsAppConnectCard() {
  const utils = trpc.useUtils();
  const [created, setCreated] = useState<CreatedCode | null>(null);
  // While a code is on screen, look for the new link so it shows up by itself.
  const status = trpc.whatsapp.status.useQuery(undefined, {
    refetchInterval: created ? 5000 : false,
  });
  const isOwner = status.data?.isOwner ?? false;
  const members = trpc.members.list.useQuery(undefined, { enabled: isOwner });
  const [teammate, setTeammate] = useState("none");
  const [access, setAccess] = useState<Access>("expenses");

  const createCode = trpc.whatsapp.createCode.useMutation({
    onSuccess: (r, input) => setCreated({ ...r, forTeammate: input.for === "teammate" }),
    onError: (e) => toast.error(e.message),
  });
  const unlink = trpc.whatsapp.unlink.useMutation({
    onSuccess: () => {
      toast.success("Number removed");
      utils.whatsapp.status.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const copyLink = (link: string) =>
    navigator.clipboard
      ?.writeText(link)
      .then(() => toast.success("Link copied"))
      .catch(() => toast.error("Couldn't copy the link"));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <MessageCircle className="h-4 w-4" />
          Connect WhatsApp
        </CardTitle>
        <CardDescription>
          Chat with pency.ai on WhatsApp: send bill photos to record expenses, ask about invoices, and
          draft Zoho invoices. Open the link on your phone, or scan the QR code, and send the
          message it fills in. Sending it proves the number is yours.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {status.isLoading ? (
          <ShimmerSkeleton className="h-24 rounded" />
        ) : !status.data?.canManage ? (
          <p className="text-[13px] text-fg-muted">
            Only owners and accountants can connect WhatsApp numbers.
          </p>
        ) : !status.data.configured ? (
          <p className="text-[13px] text-fg-muted">
            pency.ai's WhatsApp number isn't set up on this deployment yet.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <Button
                size="sm"
                onClick={() => createCode.mutate({ for: "me" })}
                disabled={createCode.isPending}
              >
                <Smartphone className="h-3.5 w-3.5" />
                Link my WhatsApp
              </Button>
            </div>

            {isOwner && (
              <form
                className="flex flex-wrap items-end gap-3 rounded border border-border p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  createCode.mutate({
                    for: "teammate",
                    userId: teammate === "none" ? null : teammate,
                    canInvoice: access === "full",
                  });
                }}
              >
                <div className="space-y-1.5">
                  <Label>Teammate</Label>
                  <Select value={teammate} onValueChange={setTeammate}>
                    <SelectTrigger className="w-52">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Not on pency.ai</SelectItem>
                      {members.data
                        ?.filter((m) => !m.isSelf)
                        .map((m) => (
                          <SelectItem key={m.userId} value={m.userId}>
                            {m.name}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>Access</Label>
                  <Select value={access} onValueChange={(v) => setAccess(v as Access)}>
                    <SelectTrigger className="w-72">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="expenses">{ACCESS_LABEL.expenses}</SelectItem>
                      <SelectItem value="full">{ACCESS_LABEL.full}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Button type="submit" size="sm" variant="secondary" disabled={createCode.isPending}>
                  <UserPlus className="h-3.5 w-3.5" />
                  Create code for a teammate
                </Button>
              </form>
            )}

            {created && (
              <div className="flex flex-wrap items-start gap-4 rounded border border-positive/30 bg-positive/5 p-3">
                {/* biome-ignore lint/performance/noImgElement: a data: URL made on the server; next/image adds nothing */}
                <img
                  src={created.qr}
                  alt="QR code that opens a WhatsApp chat with pency.ai, with the joining message typed in"
                  width={160}
                  height={160}
                  className="rounded bg-white p-1"
                />
                <div className="flex-1 space-y-2 text-[13px]">
                  <p className="text-fg">
                    {created.forTeammate
                      ? "Send this link to your teammate. When they open it on their phone and send the message, their number is linked."
                      : "On your phone, tap the button or scan the code, then send the message WhatsApp fills in."}
                  </p>
                  <blockquote className="whitespace-pre-line border-l-2 border-border pl-3 text-fg-muted">
                    {created.message}
                  </blockquote>
                  <p className="text-fg-muted">
                    Joining code{" "}
                    <span className="font-mono text-fg">
                      {created.code.slice(0, 4)}-{created.code.slice(4)}
                    </span>{" "}
                    · works once · expires {new Date(created.expiresAt).toLocaleString()} ·{" "}
                    {created.canInvoice ? "full access" : "expenses only"}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" asChild>
                      <a href={created.link} target="_blank" rel="noopener noreferrer">
                        Open WhatsApp
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => copyLink(created.link)}>
                      <Copy className="h-3 w-3" />
                      Copy link
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setCreated(null)}>
                      Done
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {status.data.links.length === 0 ? (
              <p className="text-[13px] text-fg-muted">No numbers are linked yet.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Number</TableHead>
                    <TableHead>Person</TableHead>
                    <TableHead>Access</TableHead>
                    <TableHead>Linked</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {status.data.links.map((l) => (
                    <TableRow key={l.id}>
                      <TableCell className="font-mono tabular-nums">{l.number}</TableCell>
                      <TableCell>
                        {l.userName ?? <span className="text-fg-muted">—</span>}
                        {l.isMine && <span className="text-fg-muted"> (you)</span>}
                      </TableCell>
                      <TableCell>
                        <Badge variant={l.canInvoice ? "accent" : "default"}>
                          {l.canInvoice ? "Full" : "Expenses"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-fg-muted">
                        {new Date(l.linkedAt).toLocaleDateString()}
                      </TableCell>
                      <TableCell className="text-right">
                        {(isOwner || l.isMine) && (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={unlink.isPending}
                            onClick={() => {
                              if (window.confirm(`Remove ${l.number} from pency.ai on WhatsApp?`)) {
                                unlink.mutate({ id: l.id });
                              }
                            }}
                          >
                            Remove
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
