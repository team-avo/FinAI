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
