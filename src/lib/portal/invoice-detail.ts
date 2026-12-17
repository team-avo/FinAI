/**
 * One invoice as the portal's invoice page shows it: the row from the
 * Invoices list plus its lines, taxes and payments. Built from Zoho Books when
 * the business has connected it, else from FinAI's own records.
 */
import type { InvoiceRecord } from "@/lib/dashboard/types";
import type { invoiceLines, invoices } from "@/lib/db/schema";
import type { ZohoInvoice } from "@/lib/zoho/types";

export interface InvoiceDetailLine {
  name: string;
  description: string | null;
  hsnSac: string | null;
  quantity: number;
  rate: number;
  /** "GST18 (18%)", or null for a line without tax. */
  tax: string | null;
  /** Before tax. */
  amount: number;
}

export interface InvoiceDetail {
  source: "zoho" | "db";
  /** The same shape as a row on the Invoices page, so status and totals match it. */
  record: InvoiceRecord;
  customerEmail: string | null;
  customerGstin: string | null;
  placeOfSupply: string | null;
  reference: string | null;
  notes: string | null;
  terms: string | null;
  lines: InvoiceDetailLine[];
  /** Total before tax. */
  subtotal: number;
  /** One row per tax, e.g. CGST and SGST. */
  taxes: { name: string; amount: number }[];
  payments: { date: string; amount: number; mode: string | null; reference: string | null }[];
}

const num = (v: unknown): number => {
  const n = typeof v === "string" ? Number(v.replace(/,/g, "")) : Number(v);
  return Number.isFinite(n) ? n : 0;
};
const text = (v: string | null | undefined): string | null => v?.trim() || null;

/** The taxes as separate rows: Zoho's own list, else the CGST / SGST / IGST totals. */
function taxRows(rec: InvoiceRecord, given?: ZohoInvoice["taxes"]): InvoiceDetail["taxes"] {
  const listed = (given ?? [])
    .map((t) => ({ name: text(t.tax_name) ?? "Tax", amount: num(t.tax_amount) }))
    .filter((t) => t.amount !== 0);
  if (listed.length) return listed;
  return [
    { name: "CGST", amount: rec.cgst },
    { name: "SGST", amount: rec.sgst },
    { name: "IGST", amount: rec.igst },
  ].filter((t) => t.amount !== 0);
}

/** An invoice from Zoho's GET /invoices/:id, with `record` from the same mapping as the list. */
export function zohoInvoiceDetail(z: ZohoInvoice, record: InvoiceRecord): InvoiceDetail {
  const lines: InvoiceDetailLine[] = (z.line_items ?? []).map((l) => {
    const quantity = num(l.quantity ?? 1);
    const rate = num(l.rate);
    const pct = l.tax_percentage == null ? null : num(l.tax_percentage);
    return {
      name: text(l.name) ?? text(l.description) ?? "Item",
      description: text(l.name) ? text(l.description) : null,
      hsnSac: text(l.hsn_or_sac),
      quantity,
      rate,
      tax: text(l.tax_name) ?? (pct ? `${pct}%` : null),
      amount: l.item_total == null ? Math.round(quantity * rate * 100) / 100 : num(l.item_total),
    };
  });
  const taxes = taxRows(record, z.taxes);
  const taxTotal = taxes.reduce((s, t) => s + t.amount, 0);
  return {
    source: "zoho",
    record,
    customerEmail: text(z.email),
    customerGstin: text(z.gst_no),
    placeOfSupply: text(z.place_of_supply),
    reference: text(z.reference_number),
    notes: text(z.notes),
    terms: text(z.terms),
    lines,
    subtotal:
      z.sub_total == null ? Math.round((record.total - taxTotal) * 100) / 100 : num(z.sub_total),
    taxes,
    payments: (z.payments ?? [])
      .filter((p) => p.date)
      .map((p) => ({
        date: p.date as string,
        amount: num(p.amount),
        mode: text(p.payment_mode),
        reference: text(p.reference_number),
      })),
  };
}

/** One of FinAI's own invoices (no Zoho connection), with `record` from the list's mapping. */
export function dbInvoiceDetail(
  row: typeof invoices.$inferSelect,
  rows: (typeof invoiceLines.$inferSelect)[],
  record: InvoiceRecord,
): InvoiceDetail {
  return {
    source: "db",
    record,
    customerEmail: text(row.contactEmail),
    customerGstin: text(row.contactGstin),
    placeOfSupply: null,
    reference: null,
    notes: text(row.notes),
    terms: null,
    lines: rows.map((l) => {
      const pct = num(l.taxRate);
      return {
        name: l.description,
        description: null,
        hsnSac: text(l.hsnCode),
        quantity: num(l.quantity),
        rate: num(l.rate),
        tax: pct ? `GST ${pct}%` : null,
        // FinAI stores the line with its tax; the table shows it before tax.
        amount: Math.round((num(l.amount) - num(l.taxAmount)) * 100) / 100,
      };
    }),
    subtotal: num(row.subtotal),
    taxes: taxRows(record),
    payments: [],
  };
}
