import { describe, expect, it } from "vitest";
import type { PurchaseInvoice } from "./invoice";
import {
  amountLabel,
  type BillPayload,
  billAlertText,
  billTemplateParams,
  parseBillButton,
} from "./payload";

const invoice: PurchaseInvoice = {
  isInvoice: true,
  vendorName: "Acme Supplies",
  vendorGstin: "27AAPFU0939F1ZV",
  vendorEmail: null,
  buyerName: null,
  buyerGstin: null,
  invoiceNumber: "INV-221",
  invoiceDate: "2026-12-14",
  dueDate: null,
  currency: "INR",
  lines: [{ description: "Paper", taxableAmount: 10000, gstRate: 18 }],
  subtotal: 10000,
  cgst: 900,
  sgst: 900,
  igst: 0,
  cess: 0,
  roundOff: 0,
  total: 11800,
  expenseAccount: null,
};

const payload = (over: Partial<BillPayload> = {}): BillPayload => ({
  inboundEmailId: "email_1",
  forwardedBy: "owner@gmail.com",
  vendorEmail: "billing@acme.in",
  notifiedNumbers: ["+919800000001"],
  fileName: "INV-221.pdf",
  invoice,
  warnings: [],
  interState: false,
  ...over,
});

describe("billAlertText", () => {
  it("says who it's from, how much, and asks to add it", () => {
    expect(billAlertText(payload())).toBe(
      [
        "🧾 *New invoice received*",
        "From: Acme Supplies (billing@acme.in)",
        "Invoice INV-221 · 14 Dec 2026",
        "Amount: ₹11,800.00 (₹10,000.00 + GST ₹1,800.00)",
        "Vendor GSTIN: 27AAPFU0939F1ZV",
        "Forwarded by: owner@gmail.com",
        "",
        "Add it to your books? It'll go into Zoho Books as a bill, with the invoice attached.",
      ].join("\n"),
    );
  });

  it("lists what doesn't add up, and stays within WhatsApp's 1024 characters", () => {
    const short = billAlertText(payload({ warnings: ["CGST and SGST should be equal."] }));
    expect(short).toContain("⚠️ CGST and SGST should be equal.");

    const long = billAlertText(
      payload({ warnings: Array.from({ length: 20 }, (_, i) => `Problem ${i} `.repeat(8)) }),
    );
    expect(long.length).toBeLessThanOrEqual(1024);
    expect(long).toContain("Some figures don't add up; check the PDF.");
    expect(long).toMatch(/Add it to your books\?/);
  });

  it("copes with an invoice missing its number, vendor and total", () => {
    const text = billAlertText(
      payload({
        vendorEmail: null,
        invoice: {
          ...invoice,
          vendorName: null,
          invoiceNumber: null,
          invoiceDate: null,
          total: null,
        },
      }),
    );
    expect(text).toContain("From: an unknown vendor\n");
    expect(text).toContain("Invoice (no number)\n");
    expect(text).toContain("Amount: an amount I couldn't read");
  });
});

describe("billTemplateParams", () => {
  it("gives one-line parameters, as Meta requires", () => {
    expect(billTemplateParams(payload())).toEqual([
      "Acme Supplies",
      "billing@acme.in",
      "₹11,800.00 (₹10,000.00 + GST ₹1,800.00)",
    ]);
    const [vendor, email] = billTemplateParams(
      payload({
        vendorEmail: null,
        invoice: { ...invoice, vendorName: "Acme\n\tSupplies     Ltd" },
      }),
    );
    expect(vendor).toBe("Acme Supplies Ltd");
    expect(email).toBe("no email");
  });

  it("shortens a long vendor name", () => {
    const [vendor] = billTemplateParams(
      payload({ invoice: { ...invoice, vendorName: "A".repeat(100) } }),
    );
    expect(vendor).toHaveLength(60);
    expect(vendor.endsWith("…")).toBe(true);
  });
});

describe("amountLabel", () => {
  it("shows the total alone when there's no GST", () => {
    expect(amountLabel({ ...invoice, cgst: 0, sgst: 0, total: 10000 })).toBe("₹10,000.00");
  });
});

describe("parseBillButton", () => {
  it("reads the YES / NO button ids", () => {
    expect(parseBillButton("bill_approve:abc")).toEqual({ action: "approve", approvalId: "abc" });
    expect(parseBillButton("bill_reject:abc")).toEqual({ action: "reject", approvalId: "abc" });
    expect(parseBillButton("inv_approve:abc")).toBeNull();
    expect(parseBillButton("")).toBeNull();
  });
});

describe("bills found in Gmail", () => {
  it("say where they were found instead of who forwarded them", () => {
    const text = billAlertText(payload({ source: "gmail" }));
    expect(text).toContain("Found in: owner@gmail.com (Gmail)");
    expect(text).not.toContain("Forwarded by");
    expect(billAlertText(payload())).toContain("Forwarded by: owner@gmail.com");
  });
});
