import { describe, expect, it } from "vitest";
import { applyBillEdit, type BillEdit, billEditSchema } from "./edit";
import type { PurchaseInvoice } from "./invoice";

const OURS = { gstin: "27AABCA1234B1ZH", state: null }; // Maharashtra
const VENDOR_MH = "27AAPFU0939F1ZV";
const VENDOR_KA = "29ABCDE1234F1ZW";

/** ₹10,000 + 18% GST as CGST + SGST, as read from the PDF. */
function invoice(over: Partial<PurchaseInvoice> = {}): PurchaseInvoice {
  return {
    isInvoice: true,
    vendorName: "Acme Supplies Pvt Ltd",
    vendorGstin: VENDOR_MH,
    vendorEmail: null,
    buyerName: "AdvertOut",
    buyerGstin: OURS.gstin,
    invoiceNumber: "INV-221",
    invoiceDate: "2026-12-14",
    dueDate: null,
    currency: "INR",
    lines: [{ description: "Printer paper", taxableAmount: 10000, gstRate: 18 }],
    subtotal: 10000,
    cgst: 900,
    sgst: 900,
    igst: 0,
    cess: 0,
    roundOff: 0,
    total: 11800,
    expenseAccount: "Office Supplies",
    ...over,
  };
}

/** The form as it opens: the invoice's own values. */
function editOf(inv: PurchaseInvoice, over: Partial<BillEdit> = {}): BillEdit {
  return {
    vendorName: inv.vendorName ?? "",
    vendorGstin: inv.vendorGstin,
    invoiceNumber: inv.invoiceNumber,
    invoiceDate: inv.invoiceDate,
    dueDate: inv.dueDate,
    expenseAccount: inv.expenseAccount,
    lines: inv.lines.map((l) => ({ ...l })),
    roundOff: inv.roundOff,
    ...over,
  };
}

describe("applyBillEdit", () => {
  it("keeps the printed figures when only the details change", () => {
    // GST read as ₹1 off: a name fix mustn't quietly redo the maths.
    const inv = invoice({ cgst: 900.5, sgst: 900.5, total: 11801 });
    const { invoice: out, check } = applyBillEdit(
      inv,
      editOf(inv, { vendorName: "  Acme Supplies Private Limited ", invoiceNumber: " INV-0221 " }),
      OURS,
    );
    expect(out.vendorName).toBe("Acme Supplies Private Limited");
    expect(out.invoiceNumber).toBe("INV-0221");
    expect([out.cgst, out.sgst, out.total]).toEqual([900.5, 900.5, 11801]);
    expect(check.blocking).toEqual([]);
  });

  it("works GST and the total out again when an amount changes", () => {
    const inv = invoice();
    const edit = editOf(inv, {
      lines: [{ description: "Printer paper", taxableAmount: 12000, gstRate: 18 }],
    });
    const { invoice: out, check } = applyBillEdit(inv, edit, OURS);
    expect(out.subtotal).toBe(12000);
    expect([out.cgst, out.sgst, out.igst]).toEqual([1080, 1080, 0]);
    expect(out.total).toBe(14160);
    expect(check.warnings).toEqual([]);
  });

  it("charges IGST when the corrected GSTIN is in another state", () => {
    const inv = invoice();
    const edit = editOf(inv, {
      vendorGstin: VENDOR_KA,
      lines: [{ description: "Printer paper", taxableAmount: 10000, gstRate: 18 }],
      roundOff: 0.4,
    });
    const { invoice: out } = applyBillEdit(inv, edit, OURS);
    expect([out.cgst, out.sgst, out.igst]).toEqual([0, 0, 1800]);
    expect(out.total).toBe(11800.4);
  });

  it("splits odd paise between CGST and SGST and keeps cess", () => {
    const inv = invoice({ cess: 50, total: 11850 });
    const edit = editOf(inv, {
      lines: [
        { description: "Paper", taxableAmount: 100.05, gstRate: 18 },
        { description: "Toner", taxableAmount: 2000, gstRate: 5 },
      ],
    });
    const { invoice: out } = applyBillEdit(inv, edit, OURS);
    // 18.01 + 100.00 = 118.01 of GST; 2,100.05 + 118.01 + 50 cess = 2,268.06.
    expect(out.cgst + out.sgst).toBeCloseTo(118.01, 2);
    expect(out.cgst).toBe(59);
    expect(out.sgst).toBe(59.01);
    expect(out.total).toBe(2268.06);
  });

  it("keeps the invoice's kind of GST when the states aren't known", () => {
    const inv = invoice({ vendorGstin: null, cgst: 0, sgst: 0, igst: 1800 });
    const edit = editOf(inv, {
      lines: [{ description: "Printer paper", taxableAmount: 5000, gstRate: 18 }],
    });
    const { invoice: out, check } = applyBillEdit(inv, edit, { gstin: null, state: null });
    expect([out.cgst, out.sgst, out.igst]).toEqual([0, 0, 900]);
    expect(check.warnings).toContain("GST is charged but the vendor's GSTIN isn't on the invoice.");
  });

  it("checks a corrected GSTIN, and clears warnings the correction fixed", () => {
    const inv = invoice({ invoiceNumber: null });
    const before = applyBillEdit(inv, editOf(inv), OURS).check.warnings;
    expect(before).toContain("There's no invoice number on it.");

    const after = applyBillEdit(
      inv,
      editOf(inv, { invoiceNumber: "INV-9", vendorGstin: "27aapfu0939f1zx" }),
      OURS,
    );
    expect(after.invoice.vendorGstin).toBe("27AAPFU0939F1ZX");
    expect(after.check.warnings).not.toContain("There's no invoice number on it.");
    expect(after.check.warnings.some((w) => w.includes("isn't valid"))).toBe(true);
  });
});

describe("billEditSchema", () => {
  it("refuses an empty vendor and an item without an amount", () => {
    const inv = invoice();
    expect(billEditSchema.safeParse(editOf(inv, { vendorName: "  " })).success).toBe(false);
    expect(
      billEditSchema.safeParse(
        editOf(inv, { lines: [{ description: "Paper", taxableAmount: 0, gstRate: 18 }] }),
      ).success,
    ).toBe(false);
    expect(billEditSchema.safeParse(editOf(inv, { invoiceDate: "14/12/2026" })).success).toBe(
      false,
    );
    expect(billEditSchema.safeParse(editOf(inv)).success).toBe(true);
  });
});
