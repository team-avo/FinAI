"use client";

import { BookOpen, Download } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ShimmerSkeleton } from "@/components/effects/shimmer-skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { trpc } from "@/lib/trpc/client";

type BooksSystem = "zoho" | "tally" | "finai";

const OPTIONS: { system: BooksSystem; title: string; hint: string }[] = [
  {
    system: "zoho",
    title: "Zoho Books",
    hint: "pency.ai adds invoices, bills, expenses and journals straight to your Zoho Books.",
  },
  {
    system: "tally",
    title: "TallyPrime",
    hint: "pency.ai keeps the entries, and you import them into TallyPrime with a file. Invoicing on WhatsApp needs Zoho Books for now.",
  },
  {
    system: "finai",
    title: "pency.ai only",
    hint: "pency.ai keeps your books. No other accounting software.",
  },
];

const LABEL: Record<BooksSystem, string> = { zoho: "Zoho Books", tally: "TallyPrime", finai: "pency.ai" };

/** Settings → Integrations: where the company keeps its books. */
export function BooksChoiceCard() {
  const utils = trpc.useUtils();
  const query = trpc.settings.books.useQuery();
  const save = trpc.settings.setBooks.useMutation({
    onSuccess: (r) => {
      toast.success(`Your books are now kept in ${LABEL[r.system]}`);
      utils.settings.books.invalidate();
      utils.zoho.status.invalidate();
    },
    onError: (err) => toast.error(err.message),
  });

  const current = query.data?.system;
  const canEdit = query.data?.canEdit ?? false;

  function choose(system: BooksSystem) {
    if (system === current) return;
    const ok = confirm(
      `Keep this company's books in ${LABEL[system]} from now on? Entries already added stay where they are. Nothing is moved across.`,
    );
    if (ok) save.mutate({ system });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BookOpen className="h-4 w-4" />
          Where are your books kept?
          {!query.isLoading && query.data?.chosen === null && <Badge variant="warning">Not chosen</Badge>}
        </CardTitle>
        <CardDescription>
          pency.ai records what you send on WhatsApp, email and here in one place, and only there.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {query.isLoading ? (
          <ShimmerSkeleton className="h-32 rounded" />
        ) : (
          <>
            <div className="grid gap-2" role="radiogroup" aria-label="Where are your books kept?">
              {OPTIONS.map((o) => {
                const id = `books-${o.system}`;
                return (
                  <label
                    key={o.system}
                    htmlFor={id}
                    className="flex cursor-pointer items-start gap-3 rounded-md border border-border px-3 py-2.5 has-[:checked]:border-accent has-[:disabled]:cursor-default"
                  >
                    <input
                      id={id}
                      type="radio"
                      name="books-system"
                      className="mt-1"
                      checked={current === o.system}
                      disabled={!canEdit || save.isPending}
                      onChange={() => choose(o.system)}
                    />
                    <span>
                      <span className="block text-[13px] font-medium text-fg">
                        {o.title}
                        {o.system === "zoho" && current === "zoho" && !query.data?.zohoConnected && (
                          <span className="ml-2 font-normal text-fg-muted">(not connected yet)</span>
                        )}
                      </span>
                      <span className="block text-[12px] text-fg-muted">{o.hint}</span>
                    </span>
                  </label>
                );
              })}
            </div>
            {!canEdit && (
              <p className="text-[13px] text-fg-muted">Only owners and accountants can change this.</p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

const IST_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" });

/** Today and the start of this financial year (1 April), India time. */
function thisFinancialYear(): { from: string; to: string } {
  const to = IST_DAY.format(new Date());
  const [y, m] = to.split("-").map(Number);
  return { from: `${m >= 4 ? y : y - 1}-04-01`, to };
}

const TYPE_ORDER = ["Sales", "Purchase", "Payment", "Receipt", "Contra", "Journal"];

/** Settings → Integrations, for TallyPrime: download pency.ai's entries as Tally import files. */
export function TallyExportCard() {
  const [range, setRange] = useState(thisFinancialYear);
  const valid = Boolean(range.from && range.to && range.from <= range.to);
  const summary = trpc.settings.tallyExportSummary.useQuery(range, { enabled: valid });
  const href = (file: "ledgers" | "vouchers") =>
    `/api/tally/export?file=${file}&from=${range.from}&to=${range.to}`;
  const counts = summary.data;
  const ready = valid && Boolean(counts?.vouchers);
  const breakdown = counts
    ? TYPE_ORDER.filter((t) => counts.byType[t])
        .map((t) => `${counts.byType[t]} ${t}`)
        .join(", ")
    : "";

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Download className="h-4 w-4" />
          Import into TallyPrime
        </CardTitle>
        <CardDescription>
          Download pency.ai's entries for a period and import them into your company in TallyPrime.
          Importing the same entry again should update it rather than add it twice.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor="tally-from">From</Label>
            <Input
              id="tally-from"
              type="date"
              value={range.from}
              onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="tally-to">To</Label>
            <Input
              id="tally-to"
              type="date"
              value={range.to}
              onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))}
            />
          </div>
        </div>

        <p className="text-[13px] text-fg-muted" aria-live="polite">
          {!valid
            ? "Pick a From date on or before the To date."
            : summary.isLoading
              ? "Counting entries…"
              : counts && counts.vouchers > 0
                ? `${counts.vouchers} ${counts.vouchers === 1 ? "entry" : "entries"} (${breakdown}) using ${counts.ledgers} ledgers.`
                : "No entries in these dates."}
        </p>

        <ol className="space-y-3 text-[13px] text-fg">
          <li className="flex flex-wrap items-center gap-3">
            <span className="w-5 font-mono text-fg-muted">1.</span>
            <DownloadButton href={ready ? href("ledgers") : null} label="Download ledgers" />
            <span className="text-fg-muted">
              In TallyPrime: Import → Masters, and pick this file.
            </span>
          </li>
          <li className="flex flex-wrap items-center gap-3">
            <span className="w-5 font-mono text-fg-muted">2.</span>
            <DownloadButton href={ready ? href("vouchers") : null} label="Download entries" />
            <span className="text-fg-muted">Then Import → Transactions, and pick this file.</span>
          </li>
        </ol>
        <p className="text-[12px] text-fg-muted">
          Import the ledgers first, so every entry finds its ledger. The ledgers use pency.ai's
          account names. If TallyPrime already has the same account under another name, rename it
          there to pency.ai's name before importing, so the entries land in it.
        </p>
      </CardContent>
    </Card>
  );
}

function DownloadButton({ href, label }: { href: string | null; label: string }) {
  if (!href) {
    return (
      <Button size="sm" variant="outline" disabled>
        {label}
      </Button>
    );
  }
  return (
    <Button size="sm" variant="outline" asChild>
      <a href={href} download>
        {label}
      </a>
    </Button>
  );
}
