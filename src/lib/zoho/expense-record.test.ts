import { describe, expect, it } from "vitest";
import { bankLineKey, type ExpenseContext, zohoExpenseToRecord } from "./expense-record";
import type { ZohoExpense } from "./types";

/** An expense as Zoho's expense list returns it for a filed card statement line. */
function listed(over: Partial<ZohoExpense> = {}): ZohoExpense {
  return {
    expense_id: "4455621000000123012",
    date: "2026-11-15",
    account_name: "Other Expenses",
    paid_through_account_name: "FinAI Test Card (test data)",
    description: "EMI AMAZON SELLER SERVICESBANGALORE",
    vendor_id: "",
    vendor_name: "",
    reference_number: "",
    total: 3667.01,
    total_without_tax: 3667.01,
    bcy_total: 3667.01,
    bcy_total_without_tax: 3667.01,
    has_attachment: false,
    ...over,
  };
}

function context(over: Partial<ExpenseContext> = {}): ExpenseContext {
  return {
    accountCodes: new Map(),
    bankAccountNames: new Set(["FinAI Test Card (test data)", "FinAI Sample Bank (test data)"]),
    bankPayees: new Map(),
    ...over,
  };
}

describe("zohoExpenseToRecord", () => {
  it("reads the payee from the statement text when Zoho has no vendor", () => {
    const r = zohoExpenseToRecord(listed(), context());
    expect(r.vendorName).toBe("Amazon Seller Services");
    expect(r.vendorId).toBe("name:amazon seller services");
  });

  it("prefers the payee FinAI recorded for that statement line", () => {
    const bankPayees = new Map([
      [bankLineKey("2026-11-15", 3667.01, "EMI AMAZON SELLER SERVICESBANGALORE"), "Amazon"],
    ]);
    const r = zohoExpenseToRecord(listed(), context({ bankPayees }));
    expect(r.vendorName).toBe("Amazon");
    expect(r.source).toBe("bank_feed");
  });

  it("uses the vendor set in Zoho over everything else", () => {
    const r = zohoExpenseToRecord(
      listed({ vendor_id: "v1", vendor_name: "Amazon Web Services" }),
      context(),
    );
    expect(r.vendorName).toBe("Amazon Web Services");
    expect(r.vendorId).toBe("v1");
  });

  it("names the bank or card for its own fees and the GST on them", () => {
    const fee = zohoExpenseToRecord(
      listed({
        account_name: "Bank Fees and Charges",
        description: "CONSOLIDATED FCY MARKUP FEE (Ref# VT263040075038380000020)",
      }),
      context(),
    );
    expect(fee.vendorName).toBe("FinAI Test Card (test data)");

    const gst = zohoExpenseToRecord(
      listed({ description: "CGST-VPS2730403737058-RATE 9.0 -33 (Ref# VT2630400750383800)" }),
      context(),
    );
    expect(gst.vendorName).toBe("FinAI Test Card (test data)");
  });

  it("splits the amount before GST from the GST, which the list doesn't send", () => {
    const r = zohoExpenseToRecord(
      listed({
        total: 1180,
        total_without_tax: 1000,
        bcy_total: 1180,
        bcy_total_without_tax: 1000,
      }),
      context(),
    );
    expect(r.amount).toBe(1000);
    expect(r.taxAmount).toBe(180);
    expect(r.totalAmount).toBe(1180);
  });

  it("still reads amount and tax_amount where Zoho sends them", () => {
    const r = zohoExpenseToRecord(
      listed({
        total: undefined,
        total_without_tax: undefined,
        bcy_total: undefined,
        bcy_total_without_tax: undefined,
        amount: 500,
        tax_amount: 90,
      }),
      context(),
    );
    expect(r).toMatchObject({ amount: 500, taxAmount: 90, totalAmount: 590 });
  });

  it("says the expense came with the bank when it was paid from a bank or card", () => {
    expect(zohoExpenseToRecord(listed(), context()).source).toBe("bank_feed");
  });

  it("says Zoho Books for an expense entered there and paid some other way", () => {
    const r = zohoExpenseToRecord(
      listed({ paid_through_account_name: "Petty Cash", description: "Office tea" }),
      context(),
    );
    expect(r.source).toBe("zoho");
    expect(r.vendorName).toBe("Office tea");
  });

  it("says a purchase FinAI added from chat came in by WhatsApp or the web", () => {
    const wa = zohoExpenseToRecord(
      listed({
        description: "hardware repairs · added by FinAI from WhatsApp",
        paid_through_account_name: "FinAI Sample Bank (test data)",
        vendor_id: "v1",
        vendor_name: "Khanna Hardware Shop",
      }),
      context(),
    );
    expect(wa.source).toBe("whatsapp");
    expect(wa.vendorName).toBe("Khanna Hardware Shop");
    const web = zohoExpenseToRecord(
      listed({ description: "fuel · added by FinAI from web chat" }),
      context(),
    );
    expect(web.source).toBe("manual");
  });
});
