import { z } from "zod";
import {
  checkPurchaseInvoice,
  gstStateNumber,
  type InvoiceCheck,
  normaliseInvoice,
  type PurchaseInvoice,
} from "./invoice";

/**
 * Corrections to a forwarded vendor invoice, made on the Approvals page before
 * it is added to Zoho Books. Pure, so it's unit-tested.
 */

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Dates are YYYY-MM-DD.")
  .nullable();

/** What the Approvals page lets someone correct. */
export const billEditSchema = z.object({
  vendorName: z.string().trim().min(1, "Enter the vendor's name.").max(200),
  vendorGstin: z.string().trim().max(20).nullable(),
  invoiceNumber: z.string().trim().max(50).nullable(),
  invoiceDate: isoDate,
  dueDate: isoDate,
  expenseAccount: z.string().trim().max(200).nullable(),
  lines: z
    .array(
      z.object({
        description: z.string().trim().min(1, "Describe each item.").max(200),
        taxableAmount: z.number().positive("Each item's amount must be more than zero."),
        gstRate: z.number().min(0).max(40),
      }),
    )
    .min(1, "Keep at least one item.")
    .max(20),
  roundOff: z.number().min(-100).max(100),
});

export type BillEdit = z.infer<typeof billEditSchema>;

const paise = (n: number) => Math.round(n * 100);

function sameLines(a: PurchaseInvoice["lines"], b: BillEdit["lines"]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (l, i) =>
        l.description === b[i].description &&
        paise(l.taxableAmount) === paise(b[i].taxableAmount) &&
        l.gstRate === b[i].gstRate,
    )
  );
}

/**
 * The invoice with the corrections applied, and its checks run again. When the
 * items or round-off change, GST and the total are worked out from the items,
 * as Zoho Books will: IGST for a vendor in another state, else CGST + SGST
 * (when the states aren't known, the kind of GST the invoice charged). Cess
 * stays as printed. A correction that leaves the amounts alone keeps the
 * printed figures.
 */
export function applyBillEdit(
  invoice: PurchaseInvoice,
  edit: BillEdit,
  business: { gstin?: string | null; state?: string | null },
): { invoice: PurchaseInvoice; check: InvoiceCheck } {
  let next: PurchaseInvoice = normaliseInvoice({
    ...invoice,
    vendorName: edit.vendorName.trim(),
    vendorGstin: edit.vendorGstin?.trim() || null,
    invoiceNumber: edit.invoiceNumber?.trim() || null,
    invoiceDate: edit.invoiceDate || null,
    dueDate: edit.dueDate || null,
    expenseAccount: edit.expenseAccount?.trim() || null,
  });

  const amountsChanged =
    !sameLines(invoice.lines, edit.lines) || paise(invoice.roundOff) !== paise(edit.roundOff);
  if (amountsChanged) {
    const lines = edit.lines.map((l) => ({
      description: l.description.trim(),
      taxableAmount: l.taxableAmount,
      gstRate: l.gstRate,
    }));
    const subtotal = lines.reduce((s, l) => s + paise(l.taxableAmount), 0);
    const gst = lines.reduce((s, l) => s + paise((l.taxableAmount * l.gstRate) / 100), 0);

    const vendorState = next.vendorGstin ? gstStateNumber(next.vendorGstin) : null;
    const businessState = gstStateNumber(business.gstin) ?? gstStateNumber(business.state);
    const interState =
      vendorState && businessState ? vendorState !== businessState : invoice.igst > 0;
    const cgst = interState ? 0 : Math.floor(gst / 2);
    const sgst = interState ? 0 : gst - cgst;

    next = {
      ...next,
      lines,
      subtotal: subtotal / 100,
      cgst: cgst / 100,
      sgst: sgst / 100,
      igst: interState ? gst / 100 : 0,
      roundOff: edit.roundOff,
      total: (subtotal + gst + paise(next.cess) + paise(edit.roundOff)) / 100,
    };
  }

  return { invoice: next, check: checkPurchaseInvoice(next, business) };
}
