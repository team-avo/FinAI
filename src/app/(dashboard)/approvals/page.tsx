"use client";

import {
  CheckCircle2,
  ChevronsUpDown,
  ClipboardList,
  Clock,
  MailWarning,
  Pencil,
  XCircle,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { BillDraftEditor, JournalDraftEditor } from "@/components/approvals/draft-editors";
import { ShimmerSkeleton } from "@/components/effects/shimmer-skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { BouncedInvoice } from "@/lib/approvals/bounces";
import { trpc } from "@/lib/trpc/client";
import { cn, formatINR } from "@/lib/utils";

type StatusFilter = "pending" | "approved" | "rejected" | "all";

/** Drafts that can be edited here before they're approved, and what to call each. */
const EDITABLE: Record<string, string> = {
  invoice_send: "invoice",
  journal_entry: "journal entry",
  bill_record: "bill",
};

const STATUS_COLORS: Record<string, string> = {
  pending: "text-amber-500",
  approved: "text-positive",
  rejected: "text-negative",
  edited: "text-accent",
};

const TYPE_LABELS: Record<string, string> = {
  receipt_categorize: "Receipt categorisation",
  invoice_send: "Invoice send",
  bill_record: "Vendor invoice (email)",
  journal_entry: "Journal entry",
  expense_record: "Purchase",
  large_categorize: "Large expense",
};

function timeAgo(date: Date | string) {
  const ms = Date.now() - new Date(date).getTime();
  const m = Math.floor(ms / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return new Date(date).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

function PayloadSummary({
  id,
  type,
  payload,
  pending,
}: {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  pending: boolean;
}) {
  if (type === "expense_record") {
    const total = payload.totalAmount as number | undefined;
    const vendor = payload.vendorName as string | undefined;
    const category = payload.categoryDescription as string | undefined;
    const paidFrom = payload.paidThroughName as string | undefined;
    const number = payload.vendorInvoiceNumber as string | undefined;
    return (
      <div className="text-[12px] text-fg-muted mt-1 space-y-0.5">
        {vendor && (
          <p>
            Vendor: <span className="text-fg font-medium">{vendor}</span>
          </p>
        )}
        {category && (
          <p>
            For: <span className="text-fg">{category}</span>
          </p>
        )}
        {number && (
          <p>
            Bill: <span className="text-fg">{number}</span>
          </p>
        )}
        {total != null && (
          <p>
            Amount: <span className="text-fg font-semibold">{formatINR(total)}</span>
          </p>
        )}
        {paidFrom && (
          <p>
            Paid from: <span className="text-fg">{paidFrom}</span>
          </p>
        )}
        {pending && (
          <p className="text-fg-subtle">
            {paidFrom
              ? "Approving adds it to Zoho Books as an expense."
              : "Sent before FinAI asked which account paid. If your books are in Zoho, reject it and send it again on WhatsApp, saying which account paid."}
          </p>
        )}
      </div>
    );
  }
  if (type === "invoice_send") {
    const customer = payload.customerName as string | undefined;
    const number = payload.invoiceNumber as string | undefined;
    const email = payload.customerEmail as string | null | undefined;
    const rawTotal = payload.total as number | string | undefined;
    const total = typeof rawTotal === "string" ? parseFloat(rawTotal) : rawTotal;
    return (
      <div className="text-[12px] text-fg-muted mt-1 space-y-0.5">
        {customer && (
          <p>
            Customer: <span className="text-fg font-medium">{customer}</span>
          </p>
        )}
        {number && (
          <p>
            Invoice: <span className="text-fg">{number}</span>
          </p>
        )}
        {total != null && !Number.isNaN(total) && (
          <p>
            Amount: <span className="text-fg font-semibold">{formatINR(total)}</span>
          </p>
        )}
        <p className="opacity-70">
          {email ? `Emails ${email} on approval` : "Emails the customer on approval"}
        </p>
      </div>
    );
  }
  if (type === "bill_record") {
    return <BillRecordSummary id={id} payload={payload} pending={pending} />;
  }
  if (type === "journal_entry") {
    return <JournalEntrySummary payload={payload} />;
  }
  if (type === "receipt_categorize") {
    const vendor = payload.vendorName as string | undefined;
    const raw = payload.rawText as string | undefined;
    const suggested = payload.suggestedCategory as string | undefined;
    return (
      <div className="text-[12px] text-fg-muted mt-1 space-y-0.5">
        {vendor && vendor !== "Unknown" && (
          <p>
            Vendor: <span className="text-fg font-medium">{vendor}</span>
          </p>
        )}
        {raw && <p className="line-clamp-2">{raw}</p>}
        {suggested && (
          <p>
            Suggested: <span className="text-fg">{suggested}</span>
          </p>
        )}
      </div>
    );
  }
  return (
    <pre className="text-[11px] text-fg-muted mt-1 bg-bg-elevated rounded p-1.5 overflow-x-auto max-h-20">
      {JSON.stringify(payload, null, 2)}
    </pre>
  );
}

/** A journal entry FinAI drafted on WhatsApp, waiting for a YES there or an approval here. */
function JournalEntrySummary({ payload }: { payload: Record<string, unknown> }) {
  const lines =
    (payload.lines as
      | { accountName?: string; accountId?: string | null; debit?: number; credit?: number }[]
      | undefined) ?? [];
  const posted = payload.posted as { number?: string } | undefined;
  const postsTo = payload.ledger === "finai" ? "FinAI's books" : "Zoho Books";
  return (
    <div className="text-[12px] text-fg-muted mt-1 space-y-0.5">
      {typeof payload.narration === "string" && (
        <p className="text-fg font-medium">{payload.narration}</p>
      )}
      {typeof payload.date === "string" && <p>Date: {payload.date}</p>}
      <ul className="mt-1 space-y-0.5 font-mono text-[11.5px]">
        {lines.map((l, i) => (
          <li key={i} className="flex justify-between gap-4">
            <span>
              {(l.debit ?? 0) > 0 ? "Dr" : "Cr"} {l.accountName}
              {!l.accountId && <span className="opacity-70"> (new account)</span>}
            </span>
            <span className="tabular-nums text-fg">
              {formatINR((l.debit ?? 0) > 0 ? (l.debit ?? 0) : (l.credit ?? 0))}
            </span>
          </li>
        ))}
      </ul>
      <p className="opacity-70">
        {posted
          ? `Posted to ${postsTo}${posted.number ? ` as journal ${posted.number}` : ""}.`
          : `Approving posts it to ${postsTo}.`}
      </p>
    </div>
  );
}

/** A vendor invoice forwarded by email, waiting to be added to Zoho as a bill. */
function BillRecordSummary({
  id,
  payload,
  pending,
}: {
  id: string;
  payload: Record<string, unknown>;
  /** The file is kept only until someone decides, so link to it while pending. */
  pending: boolean;
}) {
  const invoice = (payload.invoice ?? {}) as {
    vendorName?: string | null;
    vendorGstin?: string | null;
    invoiceNumber?: string | null;
    invoiceDate?: string | null;
    total?: number | null;
  };
  const warnings = (payload.warnings as string[] | undefined) ?? [];
  const forwardedBy = payload.forwardedBy as string | undefined;
  const fromGmail = payload.source === "gmail";
  const vendorEmail = payload.vendorEmail as string | null | undefined;
  return (
    <div className="text-[12px] text-fg-muted mt-1 space-y-0.5">
      <p>
        Vendor: <span className="text-fg font-medium">{invoice.vendorName ?? "Unknown"}</span>
        {vendorEmail && <span> ({vendorEmail})</span>}
      </p>
      {invoice.invoiceNumber && (
        <p>
          Invoice: <span className="text-fg">{invoice.invoiceNumber}</span>
          {invoice.invoiceDate && <span> · {invoice.invoiceDate}</span>}
        </p>
      )}
      {invoice.vendorGstin && <p>GSTIN: {invoice.vendorGstin}</p>}
      {invoice.total != null && (
        <p>
          Amount: <span className="text-fg font-semibold">{formatINR(invoice.total)}</span>
        </p>
      )}
      {warnings.map((w) => (
        <p key={w} className="text-warning">
          ⚠ {w}
        </p>
      ))}
      <p className="opacity-70">
        {forwardedBy
          ? fromGmail
            ? `Found in ${forwardedBy}'s Gmail. `
            : `Forwarded by ${forwardedBy}. `
          : ""}
        Approving adds it to Zoho Books as a bill.
        {pending && payload.fileName ? (
          <>
            {" "}
            <a
              href={`/api/approvals/${id}/bill-file`}
              className="underline"
              target="_blank"
              rel="noopener noreferrer"
            >
              View invoice
            </a>
          </>
        ) : null}
      </p>
    </div>
  );
}

function InvoiceSendCardBody({
  id,
  payload,
  editing,
  onDone,
}: {
  id: string;
  payload: Record<string, unknown>;
  editing: boolean;
  onDone: () => void;
}) {
  // Changes whenever the invoice is redrawn, here or in another tab, so the PDF
  // on screen is always the version that Approve would send.
  const version = (payload.lastEditedAt as string | undefined) ?? "";

  const currentTotal =
    typeof payload.total === "string"
      ? parseFloat(payload.total)
      : (payload.total as number | undefined);
  const currentAmount = payload.amount as number | undefined;
  const tax =
    currentAmount != null && currentTotal != null
      ? Math.round((currentTotal - currentAmount) * 100) / 100
      : 0;

  return (
    <div className="mt-2 space-y-3">
      <div className="text-[12px] text-fg-muted space-y-0.5">
        <p>
          Customer:{" "}
          <span className="text-fg font-medium">{(payload.customerName as string) ?? "—"}</span>
        </p>
        <p>
          Invoice: <span className="text-fg">{(payload.invoiceNumber as string) ?? "—"}</span>
        </p>
        {currentTotal != null && !Number.isNaN(currentTotal) && (
          <p>
            {tax > 0 ? "Total" : "Amount"}:{" "}
            <span className="text-fg font-semibold">{formatINR(currentTotal)}</span>
            {tax > 0 && ` (${formatINR(currentAmount as number)} + ${formatINR(tax)} tax)`}
          </p>
        )}
        <p className="opacity-70">
          {payload.customerEmail
            ? `Emails ${payload.customerEmail} on approval`
            : "Emails the customer on approval"}
        </p>
      </div>

      {/* Embedded live draft PDF */}
      <iframe
        key={version}
        title="Invoice preview"
        src={`/api/approvals/${id}/invoice-pdf?v=${encodeURIComponent(version)}`}
        className="w-full h-72 rounded-md border border-border bg-white"
      />

      {editing && <InvoiceEditForm id={id} payload={payload} onDone={onDone} />}
    </div>
  );
}

/** The invoice's client, amount and description, opened on the invoice as it stands. */
function InvoiceEditForm({
  id,
  payload,
  onDone,
}: {
  id: string;
  payload: Record<string, unknown>;
  onDone: () => void;
}) {
  const utils = trpc.useUtils();
  const [error, setError] = useState<string | null>(null);
  const [customerId, setCustomerId] = useState((payload.customerId as string) ?? "");
  const [customerName, setCustomerName] = useState((payload.customerName as string) ?? "");
  // The editable amount is the line amount before tax, because that is what Zoho
  // stores and adds tax to. Older rows don't carry it; blank then means "keep".
  const currentAmount = payload.amount as number | undefined;
  const [amount, setAmount] = useState(currentAmount != null ? String(currentAmount) : "");
  const [description, setDescription] = useState((payload.description as string) ?? "");
  const [custOpen, setCustOpen] = useState(false);
  const [custFilter, setCustFilter] = useState("");

  const customers = trpc.zoho.listCustomers.useQuery();

  const editInvoice = trpc.approvals.editInvoice.useMutation({
    onSuccess: async () => {
      setError(null);
      // Keep the form open (and Approve blocked) until the card shows the new version.
      await utils.approvals.list.invalidate();
      onDone();
    },
    onError: (e) => setError(e.message),
  });

  const filtered = (customers.data ?? []).filter((c) =>
    c.name.toLowerCase().includes(custFilter.trim().toLowerCase()),
  );

  function save() {
    const blankAmount = amount.trim() === "";
    const amt = Number(amount);
    if (blankAmount ? currentAmount != null : !Number.isFinite(amt) || amt <= 0) {
      setError("Enter an amount greater than zero.");
      return;
    }
    const amountChanged = !blankAmount && amt !== currentAmount;
    const descChanged = description.trim() !== ((payload.description as string) ?? "").trim();
    const custChanged = !!customerId && customerId !== ((payload.customerId as string) ?? "");
    if (!amountChanged && !descChanged && !custChanged) {
      onDone();
      return;
    }
    setError(null);
    editInvoice.mutate({
      id,
      customerId: custChanged ? customerId : undefined,
      amount: amountChanged ? amt : undefined,
      description: descChanged ? description.trim() : undefined,
    });
  }

  return (
    <div className="space-y-2 rounded-md border border-border p-3">
      <div className="space-y-1">
        <Label className="text-[11px]">Client</Label>
        <Popover open={custOpen} onOpenChange={setCustOpen}>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className="h-8 w-full justify-between text-[12px] font-normal"
            >
              {customerName || "Select a client"}
              <ChevronsUpDown className="h-3.5 w-3.5 opacity-50" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="p-0 w-[var(--radix-popover-trigger-width)]" align="start">
            <Input
              autoFocus
              placeholder="Search clients…"
              value={custFilter}
              onChange={(e) => setCustFilter(e.target.value)}
              className="h-8 border-0 border-b rounded-none text-[12px]"
            />
            <div className="max-h-56 overflow-y-auto">
              {customers.isLoading && (
                <p className="px-3 py-2 text-[12px] text-fg-muted">Loading…</p>
              )}
              {customers.isError && (
                <p className="px-3 py-2 text-[12px] text-negative">
                  Couldn't load clients — amount and description are still editable.
                </p>
              )}
              {!customers.isLoading && !customers.isError && filtered.length === 0 && (
                <p className="px-3 py-2 text-[12px] text-fg-muted">No clients found.</p>
              )}
              {filtered.map((c) => (
                <button
                  type="button"
                  key={c.id}
                  className="block w-full text-left px-3 py-1.5 text-[12px] hover:bg-bg-elevated"
                  onClick={() => {
                    setCustomerId(c.id);
                    setCustomerName(c.name);
                    setCustFilter("");
                    setCustOpen(false);
                  }}
                >
                  {c.name}
                </button>
              ))}
            </div>
          </PopoverContent>
        </Popover>
      </div>

      <div className="space-y-1">
        <Label htmlFor={`amount-${id}`} className="text-[11px]">
          Amount before tax (₹)
        </Label>
        <Input
          id={`amount-${id}`}
          type="number"
          inputMode="decimal"
          value={amount}
          placeholder={currentAmount == null ? "Leave blank to keep the current amount" : ""}
          onChange={(e) => setAmount(e.target.value)}
          className="h-8 text-[12px]"
        />
        <p className="text-[11px] text-fg-muted">Zoho adds any tax for this client on top.</p>
      </div>

      <div className="space-y-1">
        <Label className="text-[11px]">Description</Label>
        <Input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className="h-8 text-[12px]"
        />
      </div>

      {error && <p className="text-[12px] text-negative">{error}</p>}

      <div className="flex items-center gap-2 pt-1">
        <Button
          size="sm"
          className="h-7 text-[12px]"
          onClick={save}
          disabled={editInvoice.isPending}
        >
          {editInvoice.isPending ? "Saving…" : "Save changes"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-7 text-[12px]"
          onClick={() => {
            setError(null);
            onDone();
          }}
          disabled={editInvoice.isPending}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** Invoices the client never received because the email bounced. */
function BouncedEmails({ bounces }: { bounces: BouncedInvoice[] }) {
  if (!bounces.length) return null;
  return (
    <Card className="border-negative/40">
      <CardContent className="py-3 space-y-2">
        <p className="text-[13px] font-medium text-negative flex items-center gap-1.5">
          <MailWarning className="h-4 w-4" />
          {bounces.length === 1
            ? "An invoice email bounced"
            : `${bounces.length} invoice emails bounced`}
        </p>
        <ul className="space-y-1.5 text-[12px] text-fg-muted">
          {bounces.map((b) => (
            <li key={b.id}>
              <span className="text-fg font-medium">{b.invoiceNumber}</span>
              {b.customerName && <> for {b.customerName}</>}: the email to{" "}
              {b.bouncedTo ?? "the client"} bounced, so they haven't received the invoice. Correct
              their email address in Zoho, then resend the invoice from Zoho.
              {b.zohoUrl && (
                <>
                  {" "}
                  <a
                    href={b.zohoUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent hover:underline"
                  >
                    Open in Zoho
                  </a>
                </>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

export default function ApprovalsPage() {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("pending");
  const [editingIds, setEditingIds] = useState<Record<string, boolean>>({});
  const [actionError, setActionError] = useState<{ id: string; message: string } | null>(null);
  const utils = trpc.useUtils();

  const { data: items, isLoading } = trpc.approvals.list.useQuery({
    status: statusFilter,
    limit: 50,
  });
  const { data: pendingCount = 0 } = trpc.approvals.pendingCount.useQuery();
  // A bounce reaches Zoho a minute or so after sending, so keep checking while the page is open.
  const { data: bounces = [] } = trpc.approvals.bounces.useQuery(undefined, {
    refetchInterval: 120_000,
  });
  const bouncedIds = new Set(bounces.map((b) => b.id));

  // Refresh after a failure too: the item may have changed or been handled elsewhere.
  const refresh = () => {
    utils.approvals.list.invalidate();
    utils.approvals.pendingCount.invalidate();
  };
  const approve = trpc.approvals.approve.useMutation({
    onMutate: () => setActionError(null),
    onSuccess: ({ posted, type }) => {
      if (type === "journal_entry" && posted) {
        const j = posted as {
          postsTo?: string;
          number?: string;
          balances?: { account: string; balance: number }[];
        };
        const balances = (j.balances ?? [])
          .map((b) => `${b.account} now has ${formatINR(b.balance)}.`)
          .join(" ");
        toast.success(
          `Posted ${j.number ? `journal ${j.number}` : "the journal"} to ${j.postsTo ?? "your books"}. ${balances}`.trim(),
          { duration: 8_000 },
        );
        return;
      }
      const sent = posted as { alreadySent?: boolean; invoiceNumber?: string } | null;
      if (sent?.alreadySent) {
        toast.info(
          `${sent.invoiceNumber} was already marked as sent in Zoho, so it wasn't emailed again.`,
          { duration: 10_000 },
        );
      }
    },
    onError: (e, { id }) => setActionError({ id, message: e.message }),
    onSettled: refresh,
  });
  const reject = trpc.approvals.reject.useMutation({
    onMutate: () => setActionError(null),
    onError: (e, { id }) => setActionError({ id, message: e.message }),
    onSettled: refresh,
  });

  const filters: StatusFilter[] = ["pending", "approved", "rejected", "all"];

  return (
    <div className="max-w-3xl mx-auto space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h1 className="text-base font-semibold text-fg">Approvals</h1>
          {pendingCount > 0 && (
            <Badge variant="warning" className="text-[10px]">
              {pendingCount} pending
            </Badge>
          )}
        </div>
      </div>

      <BouncedEmails bounces={bounces} />

      {/* Filter tabs */}
      <div className="flex gap-1 border-b border-border pb-0">
        {filters.map((f) => (
          <button
            type="button"
            key={f}
            onClick={() => setStatusFilter(f)}
            className={cn(
              "px-3 py-1.5 text-[12px] font-medium capitalize border-b-2 -mb-px transition-colors",
              statusFilter === f
                ? "border-accent text-accent"
                : "border-transparent text-fg-muted hover:text-fg",
            )}
          >
            {f}
          </button>
        ))}
      </div>

      {isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <ShimmerSkeleton key={i} className="h-28 rounded-lg" />
          ))}
        </div>
      ) : !items?.length ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12 text-fg-muted">
            {statusFilter === "pending" ? (
              <>
                <CheckCircle2 className="h-8 w-8 mb-2 opacity-30" />
                <p className="text-sm">No pending approvals</p>
                <p className="text-[12px] mt-1 opacity-60">
                  High-value WhatsApp expenses will appear here.
                </p>
              </>
            ) : (
              <>
                <ClipboardList className="h-8 w-8 mb-2 opacity-30" />
                <p className="text-sm">No {statusFilter} items</p>
              </>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {items.map((item) => {
            const payload = item.payload as Record<string, unknown>;
            const isPending = item.status === "pending";
            const isInvoice = item.type === "invoice_send";
            const editableAs = isPending ? EDITABLE[item.type] : undefined;
            const isEditing = !!editableAs && !!editingIds[item.id];
            const setEditing = (editing: boolean) =>
              setEditingIds((prev) => ({ ...prev, [item.id]: editing }));
            const stopEditing = () => setEditing(false);
            // Approved after an edit made in the approve call itself.
            const status = item.status === "edited" ? "approved" : item.status;

            return (
              <Card key={item.id} className={cn(isPending && "border-amber-500/30")}>
                <CardHeader className="pb-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-[13px] font-medium text-fg">
                          {TYPE_LABELS[item.type] ?? item.type}
                        </p>
                        <Badge
                          variant={
                            isPending ? "warning" : status === "approved" ? "positive" : "default"
                          }
                          className="text-[10px] capitalize"
                        >
                          {status}
                        </Badge>
                        {(item.status === "edited" || payload.lastEditedAt != null) && (
                          <Badge variant="default" className="text-[10px]">
                            Edited
                          </Badge>
                        )}
                        {bouncedIds.has(item.id) && (
                          <Badge variant="negative" className="text-[10px]">
                            Email bounced
                          </Badge>
                        )}
                        {item.sourceChannel && (
                          <Badge variant="default" className="text-[10px] opacity-60 capitalize">
                            {item.sourceChannel}
                          </Badge>
                        )}
                      </div>
                      {isInvoice && isPending ? (
                        <InvoiceSendCardBody
                          id={item.id}
                          payload={payload}
                          editing={isEditing}
                          onDone={stopEditing}
                        />
                      ) : isEditing && item.type === "journal_entry" ? (
                        <JournalDraftEditor id={item.id} payload={payload} onDone={stopEditing} />
                      ) : isEditing && item.type === "bill_record" ? (
                        <BillDraftEditor id={item.id} payload={payload} onDone={stopEditing} />
                      ) : (
                        <PayloadSummary
                          id={item.id}
                          type={item.type}
                          payload={payload}
                          pending={isPending}
                        />
                      )}
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <div className="flex items-center gap-1">
                        <span className="text-[11px] text-fg-muted flex items-center gap-1">
                          <Clock className="h-3 w-3" />
                          {timeAgo(item.createdAt)}
                        </span>
                        {editableAs && !isEditing && (
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            className="text-fg-muted hover:text-fg"
                            aria-label={`Edit this ${editableAs}`}
                            title={`Edit this ${editableAs}`}
                            onClick={() => setEditing(true)}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                      {item.confidence > 0 && (
                        <span className="text-[10px] text-fg-muted">
                          {item.confidence}% confidence
                        </span>
                      )}
                    </div>
                  </div>
                </CardHeader>

                {isPending && (
                  <CardContent className="pt-0 pb-3">
                    <div className="flex items-center gap-2 mt-2">
                      <Button
                        size="sm"
                        variant="default"
                        className="h-7 text-[12px] gap-1"
                        onClick={() =>
                          approve.mutate({
                            id: item.id,
                            // Never post a version other than the one on screen.
                            seenEditedAt: editableAs
                              ? ((payload.lastEditedAt as string | undefined) ?? "")
                              : undefined,
                          })
                        }
                        disabled={approve.isPending || isEditing}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 text-[12px] gap-1 text-negative hover:text-negative"
                        onClick={() => reject.mutate({ id: item.id })}
                        disabled={reject.isPending}
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Reject
                      </Button>
                      {isEditing && (
                        <span className="text-[11px] text-fg-muted">
                          Save or cancel your changes before approving.
                        </span>
                      )}
                    </div>
                    {actionError?.id === item.id && (
                      <p role="alert" className="text-[12px] text-negative mt-2">
                        {actionError.message}
                      </p>
                    )}
                  </CardContent>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
