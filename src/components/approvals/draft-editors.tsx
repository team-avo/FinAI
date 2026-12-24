"use client";

import type { inferRouterOutputs } from "@trpc/server";
import { ChevronsUpDown, Plus, Trash2 } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { LinesEditor, newLine } from "@/components/portal/new-journal-view";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { applyBillEdit, type BillEdit, billEditSchema } from "@/lib/bills/edit";
import { GST_RATES, type PurchaseInvoice } from "@/lib/bills/invoice";
import { normaliseName } from "@/lib/journals/accounts";
import type { JournalPayload } from "@/lib/journals/drafts";
import {
  type FormLine,
  formFromDraft,
  formProblems,
  type JournalForm,
  toDraftInput,
} from "@/lib/journals/form";
import { trpc } from "@/lib/trpc/client";
import type { AppRouter } from "@/lib/trpc/root";
import { formatINR } from "@/lib/utils";

/**
 * Editors for drafts waiting on the Approvals page. Each opens on the draft as
 * it stands, saves it in place, and closes; Approve then posts what was saved.
 */

function Problems({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <ul role="alert" className="space-y-0.5 text-[12px] text-negative">
      {items.map((p) => (
        <li key={p}>{p}</li>
      ))}
    </ul>
  );
}

function SaveBar({
  saving,
  disabled,
  onSave,
  onCancel,
}: {
  saving: boolean;
  disabled?: boolean;
  onSave: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="flex items-center gap-2 pt-1">
      <Button size="sm" className="h-7 text-[12px]" onClick={onSave} disabled={saving || disabled}>
        {saving ? "Saving…" : "Save changes"}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="h-7 text-[12px]"
        onClick={onCancel}
        disabled={saving}
      >
        Cancel
      </Button>
    </div>
  );
}

/** A journal entry drafted on WhatsApp or the portal, edited before it's posted. */
export function JournalDraftEditor({
  id,
  payload,
  onDone,
}: {
  id: string;
  payload: Record<string, unknown>;
  onDone: () => void;
}) {
  const utils = trpc.useUtils();
  const accountsQ = trpc.journals.accounts.useQuery(undefined, { staleTime: 5 * 60_000 });
  const [form, setForm] = useState<JournalForm>(() =>
    formFromDraft(payload as unknown as JournalPayload),
  );
  const [problems, setProblems] = useState<string[]>([]);
  const editJournal = trpc.approvals.editJournal.useMutation();

  const accounts = accountsQ.data?.accounts ?? [];
  const known = useMemo(
    () => new Set((accountsQ.data?.accounts ?? []).map((a) => normaliseName(a.name))),
    [accountsQ.data],
  );
  const postsTo = payload.ledger === "finai" ? "pency.ai's books" : "Zoho Books";

  const setLine = (key: string, patch: Partial<FormLine>) =>
    setForm((f) => ({ ...f, lines: f.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) }));

  const save = () => {
    const found = formProblems(form, known);
    setProblems(found);
    if (found.length) return;
    editJournal.mutate(
      { id, entry: toDraftInput(form) },
      {
        onSuccess: async (res) => {
          if (res.status === "saved") {
            await utils.approvals.list.invalidate();
            if (res.warnings.length) toast.warning(res.warnings.join(" "), { duration: 10_000 });
            else toast.success("Saved. Approving posts the edited entry.");
            onDone();
          } else if (res.status === "needs_fix") {
            setProblems(res.problems);
          } else {
            setProblems(
              res.accounts.map(
                (a) =>
                  `“${a.asked}” isn’t in your chart of accounts${a.options.length ? `. Did you mean ${a.options.join(" or ")}?` : "."}`,
              ),
            );
          }
        },
        onError: (err) => setProblems([err.message]),
      },
    );
  };

  return (
    <div className="mt-2 space-y-3 rounded-md border border-border p-3">
      <div className="grid gap-2 sm:grid-cols-[10rem_minmax(0,1fr)_10rem]">
        <div className="space-y-1">
          <Label htmlFor={`jdate-${id}`} className="text-[11px]">
            Date
          </Label>
          <Input
            id={`jdate-${id}`}
            type="date"
            value={form.date}
            onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))}
            className="text-[12px]"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`jnarr-${id}`} className="text-[11px]">
            Narration
          </Label>
          <Input
            id={`jnarr-${id}`}
            value={form.narration}
            maxLength={300}
            onChange={(e) => setForm((f) => ({ ...f, narration: e.target.value }))}
            className="text-[12px]"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`jref-${id}`} className="text-[11px]">
            Reference (optional)
          </Label>
          <Input
            id={`jref-${id}`}
            value={form.reference}
            maxLength={50}
            onChange={(e) => setForm((f) => ({ ...f, reference: e.target.value }))}
            className="text-[12px]"
          />
        </div>
      </div>

      {accountsQ.error ? (
        <p className="text-[12px] text-negative">
          Couldn't load your chart of accounts, so the lines can't be edited right now.
        </p>
      ) : !accountsQ.data ? (
        <p className="text-[12px] text-fg-muted">Loading your chart of accounts…</p>
      ) : (
        <LinesEditor
          lines={form.lines}
          accounts={accounts}
          postsTo={postsTo}
          onChange={setLine}
          onAdd={() => setForm((f) => ({ ...f, lines: [...f.lines, newLine()] }))}
          onRemove={(key) =>
            setForm((f) => ({ ...f, lines: f.lines.filter((l) => l.key !== key) }))
          }
        />
      )}

      <Problems items={problems} />
      <SaveBar
        saving={editJournal.isPending}
        disabled={!accountsQ.data}
        onSave={save}
        onCancel={onDone}
      />
    </div>
  );
}

interface ItemRow {
  key: string;
  description: string;
  taxableAmount: string;
  gstRate: string;
}

let itemCount = 0;
const itemRow = (l?: PurchaseInvoice["lines"][number]): ItemRow => ({
  key: `i${++itemCount}`,
  description: l?.description ?? "",
  taxableAmount: l ? String(l.taxableAmount) : "",
  gstRate: String(l?.gstRate ?? 18),
});

const amount = (s: string) => Number(s.replace(/[₹,\s]/g, ""));

/** A vendor invoice forwarded by email, corrected before it's added to Zoho as a bill. */
export function BillDraftEditor({
  id,
  payload,
  onDone,
}: {
  id: string;
  payload: Record<string, unknown>;
  onDone: () => void;
}) {
  const utils = trpc.useUtils();
  const uid = useId();
  const invoice = payload.invoice as PurchaseInvoice;
  const [vendorName, setVendorName] = useState(invoice.vendorName ?? "");
  const [vendorGstin, setVendorGstin] = useState(invoice.vendorGstin ?? "");
  const [invoiceNumber, setInvoiceNumber] = useState(invoice.invoiceNumber ?? "");
  const [invoiceDate, setInvoiceDate] = useState(invoice.invoiceDate ?? "");
  const [dueDate, setDueDate] = useState(invoice.dueDate ?? "");
  const [expenseAccount, setExpenseAccount] = useState(invoice.expenseAccount ?? "");
  const [items, setItems] = useState<ItemRow[]>(() =>
    invoice.lines.length ? invoice.lines.map(itemRow) : [itemRow()],
  );
  const [roundOff, setRoundOff] = useState(invoice.roundOff ? String(invoice.roundOff) : "");
  const [problems, setProblems] = useState<string[]>([]);

  const accountsQ = trpc.journals.accounts.useQuery(undefined, { staleTime: 5 * 60_000 });
  const expenseAccounts = (accountsQ.data?.accounts ?? []).filter((a) => a.group === "expense");
  const editBill = trpc.approvals.editBill.useMutation();

  const edit: BillEdit = {
    vendorName,
    vendorGstin: vendorGstin.trim() || null,
    invoiceNumber: invoiceNumber.trim() || null,
    invoiceDate: invoiceDate || null,
    dueDate: dueDate || null,
    expenseAccount: expenseAccount.trim() || null,
    lines: items.map((i) => ({
      description: i.description,
      taxableAmount: amount(i.taxableAmount),
      gstRate: Number(i.gstRate),
    })),
    roundOff: roundOff.trim() ? amount(roundOff) : 0,
  };
  const parsed = billEditSchema.safeParse(edit);
  // The totals Zoho will show. Tax kind needs the business's state, which the
  // server knows; the amounts don't.
  const preview = parsed.success
    ? applyBillEdit(invoice, parsed.data, { gstin: null, state: null }).invoice
    : null;

  const setItem = (key: string, patch: Partial<ItemRow>) =>
    setItems((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const save = () => {
    const unreadable = [...items.map((i) => i.taxableAmount), roundOff].some(
      (v) => v.trim() !== "" && !Number.isFinite(amount(v)),
    );
    if (unreadable) {
      setProblems(["Amounts are numbers in rupees, like 1250.50."]);
      return;
    }
    if (!parsed.success) {
      setProblems([...new Set(parsed.error.issues.map((i) => i.message))]);
      return;
    }
    setProblems([]);
    editBill.mutate(
      { id, invoice: parsed.data },
      {
        onSuccess: async (res) => {
          await utils.approvals.list.invalidate();
          toast.success(
            res.total != null
              ? `Saved. Approving adds the bill for ${formatINR(res.total)} to Zoho.`
              : "Saved.",
          );
          onDone();
        },
        onError: (err) => setProblems([err.message]),
      },
    );
  };

  const field = (
    key: string,
    label: string,
    value: string,
    set: (v: string) => void,
    props: React.InputHTMLAttributes<HTMLInputElement> = {},
  ) => (
    <div className="space-y-1">
      <Label htmlFor={`${uid}-${key}`} className="text-[11px]">
        {label}
      </Label>
      <Input
        id={`${uid}-${key}`}
        value={value}
        onChange={(e) => set(e.target.value)}
        className="text-[12px]"
        {...props}
      />
    </div>
  );

  const rates = [...new Set([...GST_RATES, ...invoice.lines.map((l) => l.gstRate)])].sort(
    (a, b) => a - b,
  );

  return (
    <div className="mt-2 space-y-3 rounded-md border border-border p-3">
      <div className="grid gap-2 sm:grid-cols-2">
        {field("vendor", "Vendor", vendorName, setVendorName, { maxLength: 200 })}
        {field("gstin", "Vendor GSTIN", vendorGstin, setVendorGstin, {
          maxLength: 20,
          placeholder: "Not on the invoice",
          className: "text-[12px] font-mono uppercase",
        })}
        {field("number", "Invoice number", invoiceNumber, setInvoiceNumber, { maxLength: 50 })}
        {field("date", "Invoice date", invoiceDate, setInvoiceDate, { type: "date" })}
        {field("due", "Due date (optional)", dueDate, setDueDate, { type: "date" })}
        {field("account", "Expense account", expenseAccount, setExpenseAccount, {
          list: `${uid}-accounts`,
          maxLength: 200,
          placeholder: "e.g. Office Supplies",
        })}
        <datalist id={`${uid}-accounts`}>
          {expenseAccounts.map((a) => (
            <option key={a.name} value={a.name} />
          ))}
        </datalist>
      </div>

      <div className="space-y-1.5">
        <div className="hidden grid-cols-[minmax(0,1fr)_8rem_6rem_2rem] gap-2 text-[11px] font-medium text-fg-muted sm:grid">
          <span>Item</span>
          <span className="text-right">Amount before GST ₹</span>
          <span>GST</span>
          <span />
        </div>
        {items.map((it, i) => (
          <div
            key={it.key}
            className="grid grid-cols-[minmax(0,1fr)_8rem_6rem_2rem] items-center gap-2"
          >
            <Input
              aria-label={`Item ${i + 1}`}
              value={it.description}
              maxLength={200}
              onChange={(e) => setItem(it.key, { description: e.target.value })}
              className="text-[12px]"
            />
            <Input
              aria-label={`Item ${i + 1} amount before GST`}
              inputMode="decimal"
              value={it.taxableAmount}
              placeholder="0.00"
              onChange={(e) => setItem(it.key, { taxableAmount: e.target.value })}
              className="text-right text-[12px] tabular-nums"
            />
            <select
              aria-label={`Item ${i + 1} GST rate`}
              value={it.gstRate}
              onChange={(e) => setItem(it.key, { gstRate: e.target.value })}
              className="h-8 rounded border border-border bg-bg-elevated px-2 text-[12px] text-fg"
            >
              {rates.map((r) => (
                <option key={r} value={String(r)}>
                  {r}%
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label={`Remove item ${i + 1}`}
              onClick={() => setItems((rows) => rows.filter((r) => r.key !== it.key))}
              disabled={items.length <= 1}
              className="flex h-8 w-8 items-center justify-center rounded text-fg-subtle hover:text-negative disabled:invisible"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <Button
            size="sm"
            variant="ghost"
            className="h-7 gap-1 text-[12px]"
            onClick={() => setItems((rows) => [...rows, itemRow()])}
            disabled={items.length >= 20}
          >
            <Plus className="h-3.5 w-3.5" /> Add item
          </Button>
          <div className="flex items-center gap-2 text-[12px] text-fg-muted">
            <Label htmlFor={`${uid}-round`} className="text-[11px]">
              Round-off ₹
            </Label>
            <Input
              id={`${uid}-round`}
              inputMode="decimal"
              value={roundOff}
              placeholder="0.00"
              onChange={(e) => setRoundOff(e.target.value)}
              className="h-7 w-20 text-right text-[12px] tabular-nums"
            />
          </div>
        </div>
      </div>

      {preview && (
        <p className="text-[12px] text-fg-muted">
          Subtotal {formatINR(preview.subtotal ?? 0)} · GST{" "}
          {formatINR(preview.cgst + preview.sgst + preview.igst)}
          {preview.cess ? ` · Cess ${formatINR(preview.cess)}` : ""} ·{" "}
          <span className="font-semibold text-fg">Total {formatINR(preview.total ?? 0)}</span>
        </p>
      )}

      <Problems items={problems} />
      <SaveBar saving={editBill.isPending} onSave={save} onCancel={onDone} />
    </div>
  );
}

type InvoiceDraft = inferRouterOutputs<AppRouter>["approvals"]["invoiceDraft"];

interface InvoiceRow {
  key: string;
  lineItemId: string | null;
  name: string;
  description: string;
  quantity: string;
  rate: string;
  /** The line's GST as Zoho names it; null for a line added here. */
  tax: string | null;
}

let invoiceRowCount = 0;
const invoiceRow = (l?: InvoiceDraft["lines"][number]): InvoiceRow => ({
  key: `r${++invoiceRowCount}`,
  lineItemId: l?.lineItemId ?? null,
  name: l?.name ?? "",
  description: l?.description ?? "",
  quantity: String(l?.quantity ?? 1),
  rate: l ? String(l.rate) : "",
  tax: l?.tax ?? null,
});

/**
 * A sales invoice drafted on WhatsApp, edited before it's emailed: the client
 * and every line on it. Opens on the draft as Zoho has it now.
 */
export function InvoiceDraftEditor({
  id,
  payload,
  onDone,
}: {
  id: string;
  payload: Record<string, unknown>;
  onDone: () => void;
}) {
  const draft = trpc.approvals.invoiceDraft.useQuery(
    { id },
    { staleTime: 0, retry: 1, refetchOnWindowFocus: false },
  );
  if (draft.error || !draft.data) {
    return (
      <div className="space-y-2 rounded-md border border-border p-3">
        {draft.error ? (
          <p role="alert" className="text-[12px] text-negative">
            Couldn't load the invoice from Zoho: {draft.error.message}
          </p>
        ) : (
          <p className="text-[12px] text-fg-muted">Loading the invoice from Zoho…</p>
        )}
        <Button size="sm" variant="ghost" className="h-7 text-[12px]" onClick={onDone}>
          Cancel
        </Button>
      </div>
    );
  }
  return <InvoiceFields id={id} payload={payload} draft={draft.data} onDone={onDone} />;
}

function InvoiceFields({
  id,
  payload,
  draft,
  onDone,
}: {
  id: string;
  payload: Record<string, unknown>;
  draft: InvoiceDraft;
  onDone: () => void;
}) {
  const utils = trpc.useUtils();
  const uid = useId();
  const startCustomerId = (payload.customerId as string) ?? "";
  const [customerId, setCustomerId] = useState(startCustomerId);
  const [customerName, setCustomerName] = useState((payload.customerName as string) ?? "");
  const [custOpen, setCustOpen] = useState(false);
  const [custFilter, setCustFilter] = useState("");
  const [initial] = useState<InvoiceRow[]>(() =>
    draft.lines.length ? draft.lines.map(invoiceRow) : [invoiceRow()],
  );
  const [rows, setRows] = useState<InvoiceRow[]>(initial);
  const [problems, setProblems] = useState<string[]>([]);

  const customers = trpc.zoho.listCustomers.useQuery();
  const editInvoice = trpc.approvals.editInvoice.useMutation();
  const filtered = (customers.data ?? []).filter((c) =>
    c.name.toLowerCase().includes(custFilter.trim().toLowerCase()),
  );

  const setRow = (key: string, patch: Partial<InvoiceRow>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const lineAmount = (r: InvoiceRow) => {
    const q = amount(r.quantity);
    const rate = amount(r.rate);
    return Number.isFinite(q) && Number.isFinite(rate) ? Math.round(q * rate * 100) / 100 : null;
  };
  const itemsTotal = rows.reduce((sum, r) => sum + (lineAmount(r) ?? 0), 0);
  const firstTax = rows.find((r) => r.tax)?.tax ?? initial.find((r) => r.tax)?.tax ?? null;

  const save = () => {
    const found: string[] = [];
    rows.forEach((r, i) => {
      const label = `Item ${i + 1}`;
      if (!r.name.trim()) found.push(`${label} needs a name.`);
      const q = amount(r.quantity);
      const rate = amount(r.rate);
      if (!Number.isFinite(q) || q <= 0)
        found.push(`${label}: the quantity must be more than zero.`);
      if (!Number.isFinite(rate) || rate <= 0)
        found.push(`${label}: the rate must be more than zero.`);
    });
    setProblems(found);
    if (found.length) return;

    const same = (a: InvoiceRow, b: InvoiceRow) =>
      a.lineItemId === b.lineItemId &&
      a.name.trim() === b.name.trim() &&
      a.description.trim() === b.description.trim() &&
      amount(a.quantity) === amount(b.quantity) &&
      amount(a.rate) === amount(b.rate);
    const linesChanged =
      rows.length !== initial.length || rows.some((r, i) => !same(r, initial[i]));
    const custChanged = !!customerId && customerId !== startCustomerId;
    if (!linesChanged && !custChanged) {
      onDone();
      return;
    }

    editInvoice.mutate(
      {
        id,
        customerId: custChanged ? customerId : undefined,
        lines: rows.map((r) => ({
          lineItemId: r.lineItemId ?? undefined,
          name: r.name.trim(),
          description: r.description.trim() || undefined,
          quantity: amount(r.quantity),
          rate: amount(r.rate),
        })),
      },
      {
        onSuccess: async (saved) => {
          await utils.approvals.list.invalidate();
          const total = (saved.payload as { total?: number } | null)?.total;
          toast.success(
            total != null
              ? `Saved. The invoice now comes to ${formatINR(Number(total))}; check the PDF before approving.`
              : "Saved. Check the PDF before approving.",
          );
          onDone();
        },
        onError: (err) => setProblems([err.message]),
      },
    );
  };

  const grid = "grid grid-cols-[minmax(0,1fr)_4.5rem_7rem_6.5rem_2rem] items-start gap-2";

  return (
    <div className="space-y-3 rounded-md border border-border p-3">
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
                  Couldn't load clients. The items can still be edited.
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

      <div className="space-y-2">
        <div className={`${grid} hidden text-[11px] font-medium text-fg-muted sm:grid`}>
          <span>Item</span>
          <span className="text-right">Qty</span>
          <span className="text-right">{draft.isInclusiveTax ? "Rate incl. GST ₹" : "Rate ₹"}</span>
          <span className="text-right">Amount</span>
          <span />
        </div>
        {rows.map((r, i) => {
          const amt = lineAmount(r);
          return (
            <div key={r.key} className={grid}>
              <div className="min-w-0 space-y-1">
                <Input
                  aria-label={`Item ${i + 1} name`}
                  value={r.name}
                  maxLength={200}
                  placeholder="What's being billed"
                  onChange={(e) => setRow(r.key, { name: e.target.value })}
                  className="text-[12px]"
                />
                <Input
                  aria-label={`Item ${i + 1} description`}
                  value={r.description}
                  maxLength={2000}
                  placeholder="Description (optional)"
                  onChange={(e) => setRow(r.key, { description: e.target.value })}
                  className="h-7 text-[11.5px]"
                />
                <p className="text-[11px] text-fg-subtle">
                  {r.tax ?? (firstTax ? `${firstTax}, as the first item` : "No GST")}
                </p>
              </div>
              <Input
                aria-label={`Item ${i + 1} quantity`}
                inputMode="decimal"
                value={r.quantity}
                onChange={(e) => setRow(r.key, { quantity: e.target.value })}
                className="text-right text-[12px] tabular-nums"
              />
              <Input
                aria-label={`Item ${i + 1} rate`}
                inputMode="decimal"
                value={r.rate}
                placeholder="0.00"
                onChange={(e) => setRow(r.key, { rate: e.target.value })}
                className="text-right text-[12px] tabular-nums"
              />
              <p className="h-8 pt-1.5 text-right text-[12px] tabular-nums text-fg">
                {amt != null ? formatINR(amt) : "—"}
              </p>
              <button
                type="button"
                aria-label={`Delete item ${i + 1}`}
                title="Delete this item"
                onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                disabled={rows.length <= 1}
                className="flex h-8 w-8 items-center justify-center rounded text-fg-subtle hover:text-negative disabled:invisible"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <Button
            size="sm"
            variant="ghost"
            className="h-7 gap-1 text-[12px]"
            onClick={() => setRows((rs) => [...rs, invoiceRow()])}
            disabled={rows.length >= 25}
          >
            <Plus className="h-3.5 w-3.5" /> Add item
          </Button>
          <p id={`${uid}-total`} className="text-[12px] text-fg-muted">
            Items <span className="font-semibold text-fg">{formatINR(itemsTotal)}</span>
            {draft.isInclusiveTax ? " · GST included" : " · Zoho adds GST on top"}
          </p>
        </div>
      </div>

      <Problems items={problems} />
      <SaveBar saving={editInvoice.isPending} onSave={save} onCancel={onDone} />
    </div>
  );
}
