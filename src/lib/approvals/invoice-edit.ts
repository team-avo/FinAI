import type { DraftInvoiceLine } from "@/lib/zoho/invoices";
import type { ZohoInvoice } from "@/lib/zoho/types";
import type { InvoiceSendPayload } from "./execute";

export interface InvoiceEditInput {
  customerId?: string;
  amount?: number;
  description?: string;
}

export interface ResolvedInvoiceEdit {
  customerChanged: boolean;
  customerId: string;
  description: string;
  amount: number;
  line: { name: string; rate: number };
}

/**
 * Merge an edit onto the current invoice_send payload and validate it. Pure:
 * no Zoho/DB calls. The mutation calls this, then applies the result to Zoho.
 *
 * - amount defaults to the payload's current total; must be > 0.
 * - description defaults to the payload's stored description, else
 *   `fallbackDescription` (read live from Zoho for legacy rows); must be non-blank.
 * - customerId defaults to the current customer; `customerChanged` tells the
 *   caller whether it must re-resolve the contact's name/email.
 */
export function resolveInvoiceEdit(args: {
  payload: InvoiceSendPayload;
  input: InvoiceEditInput;
  fallbackDescription?: string;
}): ResolvedInvoiceEdit {
  const { payload, input, fallbackDescription } = args;

  const touched =
    input.customerId !== undefined || input.amount !== undefined || input.description !== undefined;
  if (!touched) throw new Error("Nothing to change — provide a client, amount, or description.");

  const currentTotal = typeof payload.total === "string" ? Number(payload.total) : payload.total;
  const amount = input.amount ?? currentTotal ?? NaN;
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Amount must be a positive number.");
  }

  const rawDescription =
    input.description !== undefined
      ? input.description
      : payload.description?.trim()
        ? payload.description
        : fallbackDescription;
  const description = (rawDescription ?? "").trim();
  if (!description) throw new Error("Description can't be blank.");

  const customerId = input.customerId ?? payload.customerId ?? "";
  const customerChanged = input.customerId !== undefined && input.customerId !== payload.customerId;

  return {
    customerChanged,
    customerId,
    description,
    amount,
    line: { name: description, rate: amount },
  };
}

/** An invoice line as the Approvals page edits it. */
export interface InvoiceLineInput {
  /** The Zoho line it came from; absent for a line added in the editor. */
  lineItemId?: string;
  name: string;
  description?: string;
  quantity: number;
  rate: number;
}

export const MAX_INVOICE_LINES = 25;

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The invoice's lines as edited, checked and ready for Zoho. Pure. A line kept
 * from the draft keeps its own GST and HSN/SAC code; a line added in the editor
 * takes the GST of the draft's first line, so the invoice stays on one rate
 * unless someone sets another in Zoho. A line left out is deleted.
 */
export function resolveInvoiceLines(
  input: InvoiceLineInput[],
  live: NonNullable<ZohoInvoice["line_items"]>,
): { lines: DraftInvoiceLine[]; description: string } {
  if (input.length === 0) throw new Error("An invoice needs at least one item.");
  if (input.length > MAX_INVOICE_LINES) {
    throw new Error(`An invoice can have at most ${MAX_INVOICE_LINES} items here.`);
  }
  const byId = new Map(live.filter((l) => l.line_item_id).map((l) => [l.line_item_id, l]));
  const firstTax = live.find((l) => l.tax_id)?.tax_id || undefined;

  const lines = input.map((l, i): DraftInvoiceLine => {
    const label = `Item ${i + 1}`;
    const name = l.name.trim();
    if (!name) throw new Error(`${label} needs a name.`);
    if (!Number.isFinite(l.quantity) || l.quantity <= 0) {
      throw new Error(`${label}: the quantity must be more than zero.`);
    }
    if (!Number.isFinite(l.rate) || l.rate <= 0) {
      throw new Error(`${label}: the rate must be more than zero.`);
    }
    const from = l.lineItemId ? byId.get(l.lineItemId) : undefined;
    return {
      lineItemId: from?.line_item_id,
      name,
      description: l.description?.trim() || undefined,
      quantity: round2(l.quantity),
      rate: round2(l.rate),
      taxId: from ? from.tax_id || undefined : firstTax,
      hsnOrSac: from?.hsn_or_sac || undefined,
    };
  });
  return { lines, description: lines[0].name };
}
