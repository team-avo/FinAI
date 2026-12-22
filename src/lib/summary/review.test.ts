import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ db: {} }));
vi.mock("@/lib/whatsapp/client", () => ({}));

const { parseReviewId, reviewCardText, toReviewItem } = await import("./review");

const PHONE = "919800000001";
const OTHER = "919800000009";
type Row = Parameters<typeof toReviewItem>[0];
const row = (type: string, payload: unknown) =>
  ({ id: "ap1", orgId: "org1", type, payload, status: "pending" }) as unknown as Row;

const invoiceDraft = (whatsappTo: string | null) =>
  row("invoice_send", {
    zohoConnectionId: "c1",
    zohoInvoiceId: "z1",
    invoiceNumber: "INV-000123",
    customerName: "Kumar Traders",
    description: "Website design",
    total: "45000",
    whatsappTo,
  });

const bill = (notifiedNumbers: string[]) =>
  row("bill_record", {
    inboundEmailId: "e1",
    source: "forward",
    forwardedBy: "a@b.in",
    vendorEmail: null,
    notifiedNumbers,
    fileName: null,
    warnings: [],
    interState: false,
    invoice: {
      isInvoice: true,
      vendorName: "Sharma Stationers",
      vendorGstin: null,
      vendorEmail: null,
      buyerName: null,
      buyerGstin: null,
      invoiceNumber: "SS-1042",
      invoiceDate: "2026-12-18",
      dueDate: null,
      currency: "INR",
      lines: [],
      subtotal: 10508,
      cgst: 946,
      sgst: 946,
      igst: 0,
      cess: 0,
      roundOff: 0,
      total: 12400,
      expenseAccount: null,
    },
  });

describe("parseReviewId", () => {
  it("reads Review now and the buttons on a card", () => {
    expect(parseReviewId("summary_review")).toEqual({ start: true });
    expect(parseReviewId("rv:a:ap1")).toEqual({ action: "approve", approvalId: "ap1" });
    expect(parseReviewId("rv:r:ap1")).toEqual({ action: "reject", approvalId: "ap1" });
    expect(parseReviewId("rv:s:ap1")).toEqual({ action: "skip", approvalId: "ap1" });
    expect(parseReviewId("rv:x:ap1")).toBeNull();
    expect(parseReviewId("bill_approve:ap1")).toBeNull();
  });
});

describe("toReviewItem", () => {
  it("lists an invoice draft for the number it was sent to, or one from the web", () => {
    expect(toReviewItem(invoiceDraft(PHONE), PHONE)).toMatchObject({
      kind: "invoice",
      name: "Kumar Traders",
      total: 45000,
      detail: "INV-000123 · Website design",
    });
    expect(toReviewItem(invoiceDraft(null), OTHER)).not.toBeNull();
    expect(toReviewItem(invoiceDraft(PHONE), OTHER)).toBeNull();
  });

  it("lists a forwarded bill only for the numbers it was put to", () => {
    expect(toReviewItem(bill([`+${PHONE}`]), PHONE)).toMatchObject({
      kind: "bill",
      label: "Bill",
      name: "Sharma Stationers",
      total: 12400,
    });
    expect(toReviewItem(bill([`+${PHONE}`]), OTHER)).toBeNull();
  });

  it("lists an expense from a bill photo with its GST in the total", () => {
    const expense = row("expense_record", {
      vendorName: "Uber",
      categoryDescription: "Travel",
      amount: 1000,
      cgst: 90,
      sgst: 90,
      igst: 0,
    });
    expect(toReviewItem(expense, PHONE)).toMatchObject({
      kind: "bill",
      label: "Expense",
      name: "Uber",
      total: 1180,
    });
  });

  it("skips anything else, and malformed rows", () => {
    expect(toReviewItem(row("journal_entry", {}), PHONE)).toBeNull();
    expect(toReviewItem(row("invoice_send", { nope: true }), PHONE)).toBeNull();
  });
});

describe("reviewCardText", () => {
  it("shows where the person is, who it's for and the amount", () => {
    const inv = toReviewItem(invoiceDraft(PHONE), PHONE);
    if (!inv) throw new Error("expected an item");
    expect(reviewCardText(inv, 1, 3)).toBe(
      "1 of 3 · Invoice draft\n*Kumar Traders*, ₹45,000 incl. GST\nINV-000123 · Website design",
    );
    const b = toReviewItem(bill([`+${PHONE}`]), PHONE);
    if (!b) throw new Error("expected an item");
    expect(reviewCardText(b, 2, 3)).toBe(
      "2 of 3 · Bill\n*Sharma Stationers*, ₹12,400\nInvoice SS-1042",
    );
  });
});
