import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ZohoChartOfAccount, ZohoContact } from "@/lib/zoho/types";

/** Purchases from chat, added to Zoho Books as expenses. Zoho is mocked. */

const zoho = vi.hoisted(() => ({
  accounts: [] as ZohoChartOfAccount[],
  vendors: [] as ZohoContact[],
  created: [] as Record<string, unknown>[],
  newVendors: [] as Record<string, unknown>[],
  businessState: "Maharashtra",
  fail: null as Error | null,
}));

vi.mock("@/lib/db/client", () => ({ db: {} }));
vi.mock("@/lib/zoho/auth", () => ({ findConnectionForUserOrg: async () => null }));
vi.mock("@/lib/zoho/aggregator", () => ({ dropCachedAggregate: async () => {} }));
vi.mock("@/lib/zoho/bills", () => ({
  listZohoAccounts: async () => zoho.accounts,
  searchZohoVendors: async (_c: unknown, q: { name?: string }) =>
    zoho.vendors.filter((v) => q.name && v.contact_name.startsWith(q.name)),
  createZohoVendor: async (_c: unknown, body: Record<string, unknown>) => {
    zoho.newVendors.push(body);
    return { contact_id: "v_new", contact_name: body.contact_name };
  },
}));
vi.mock("@/lib/zoho/invoices", () => ({
  listZohoTaxes: async () => [
    { tax_id: "gst18", tax_name: "GST18", tax_percentage: 18, tax_type: "tax_group" },
    { tax_id: "igst18", tax_name: "IGST18", tax_percentage: 18, tax_specific_type: "igst" },
  ],
  getZohoOrganisationState: async () => zoho.businessState,
}));
vi.mock("@/lib/zoho/expenses", () => ({
  createZohoExpense: async (_c: unknown, body: Record<string, unknown>) => {
    if (zoho.fail) throw zoho.fail;
    zoho.created.push(body);
    const amount = body.amount as number;
    return { expense_id: "exp_1", total: body.tax_id ? amount * 1.18 : amount };
  },
}));

const { ZohoApiError } = await import("@/lib/zoho/client");
const { choosePaidThrough, expenseDescription, PurchaseRecordError, recordPurchaseInZoho } =
  await import("./zoho");

const acct = (account_id: string, account_name: string, account_type: string) => ({
  account_id,
  account_name,
  account_type,
});
const chart = [
  acct("e1", "Repairs and Maintenance", "expense"),
  acct("e2", "Other Expenses", "expense"),
  acct("b1", "HDFC Bank Current", "bank"),
  acct("b2", "ICICI Bank", "bank"),
  acct("c1", "Petty Cash", "cash"),
  acct("c2", "Undeposited Funds", "cash"),
  acct("cc1", "Amex Card", "credit_card"),
  acct("w1", "Swiggy Wallet", "other_current_asset"),
];
const conn = { id: "conn_1" } as never;
const pettyCash = { accountId: "c1", name: "Petty Cash" };
const hardware = {
  vendorName: "Khanna Hardware Shop",
  categoryDescription: "hardware repairs",
  amount: 450,
  cgst: 0,
  sgst: 0,
  igst: 0,
  date: "2026-12-23",
};

describe("choosePaidThrough", () => {
  const pick = (said?: string) => {
    const r = choosePaidThrough(chart, said);
    return "account" in r ? r.account.account_id : r.ask;
  };

  it("asks with the bank, cash and card accounts when the user didn't say", () => {
    expect(pick()).toEqual(["HDFC Bank Current", "ICICI Bank", "Petty Cash", "Amex Card"]);
  });

  it("finds the account by its name or a word of it", () => {
    expect(pick("Petty Cash")).toBe("c1");
    expect(pick("HDFC")).toBe("b1");
    expect(pick("paid from my hdfc account")).toBe("b1");
    expect(pick("swiggy wallet")).toBe("w1");
  });

  it("takes a kind of account when the company has one of that kind", () => {
    expect(pick("cash")).toBe("c1");
    expect(pick("credit card")).toBe("cc1");
    expect(pick("by card")).toBe("cc1");
  });

  it("asks between the accounts of that kind when there are several", () => {
    expect(pick("UPI")).toEqual(["HDFC Bank Current", "ICICI Bank"]);
    expect(pick("bank")).toEqual(["HDFC Bank Current", "ICICI Bank"]);
    expect(pick("Kotak")).toEqual(["HDFC Bank Current", "ICICI Bank", "Petty Cash", "Amex Card"]);
  });

  it("takes UPI as the bank when there's one bank account", () => {
    const oneBank = chart.filter((a) => a.account_id !== "b2");
    const r = choosePaidThrough(oneBank, "gpay");
    expect("account" in r && r.account.account_id).toBe("b1");
  });
});

describe("expenseDescription", () => {
  it("says what it was for and that FinAI added it, in 100 characters", () => {
    expect(expenseDescription(hardware, "whatsapp")).toBe(
      "hardware repairs · added by FinAI from WhatsApp",
    );
    const long = expenseDescription({ ...hardware, notes: "x".repeat(200) }, "web");
    expect(long).toHaveLength(100);
    expect(long.endsWith("… · added by FinAI from web chat")).toBe(true);
  });
});

describe("recordPurchaseInZoho", () => {
  beforeEach(() => {
    zoho.accounts = chart;
    zoho.vendors = [];
    zoho.created = [];
    zoho.newVendors = [];
    zoho.businessState = "Maharashtra";
    zoho.fail = null;
  });

  it("adds a purchase with no GST as an expense paid from the account given", async () => {
    const r = await recordPurchaseInZoho(conn, hardware, pettyCash, "whatsapp");
    expect(zoho.newVendors).toEqual([
      expect.objectContaining({
        contact_name: "Khanna Hardware Shop",
        contact_type: "vendor",
        gst_treatment: "business_none",
      }),
    ]);
    expect(zoho.created).toEqual([
      {
        account_id: "e1",
        paid_through_account_id: "c1",
        date: "2026-12-23",
        amount: 450,
        is_inclusive_tax: false,
        vendor_id: "v_new",
        reference_number: undefined,
        description: "hardware repairs · added by FinAI from WhatsApp",
      },
    ]);
    expect(r).toMatchObject({ status: "recorded", total: 450, paidThrough: "Petty Cash" });
    expect(r.message).toBe(
      "Added to Zoho Books: ₹450.00 to Khanna Hardware Shop, booked to Repairs and Maintenance, paid from Petty Cash.",
    );
  });

  it("uses the vendor already in Zoho", async () => {
    zoho.vendors = [{ contact_id: "v1", contact_name: "Khanna Hardware Shop" } as ZohoContact];
    await recordPurchaseInZoho(conn, hardware, pettyCash, "whatsapp");
    expect(zoho.newVendors).toEqual([]);
    expect(zoho.created[0].vendor_id).toBe("v1");
  });

  it("claims GST from a registered vendor in the same state", async () => {
    const r = await recordPurchaseInZoho(
      conn,
      {
        ...hardware,
        amount: 1000,
        cgst: 90,
        sgst: 90,
        vendorGstin: "27aapfu0939f1zv",
        vendorInvoiceNumber: "KH/221",
      },
      { accountId: "b1", name: "HDFC Bank Current" },
      "whatsapp",
    );
    expect(zoho.created[0]).toMatchObject({
      amount: 1000,
      tax_id: "gst18",
      gst_no: "27AAPFU0939F1ZV",
      source_of_supply: "MH",
      destination_of_supply: "MH",
      reference_number: "KH/221",
      paid_through_account_id: "b1",
    });
    expect(r.gstInCost).toBeNull();
  });

  it("uses IGST when the vendor is in another state", async () => {
    zoho.businessState = "Karnataka";
    await recordPurchaseInZoho(
      conn,
      { ...hardware, amount: 1000, igst: 180, vendorGstin: "27AAPFU0939F1ZV" },
      pettyCash,
      "web",
    );
    expect(zoho.created[0]).toMatchObject({
      tax_id: "igst18",
      source_of_supply: "MH",
      destination_of_supply: "KA",
      description: "hardware repairs · added by FinAI from web chat",
    });
  });

  it("puts GST in the cost when there's no GSTIN to claim it against", async () => {
    const r = await recordPurchaseInZoho(
      conn,
      { ...hardware, amount: 1000, cgst: 90, sgst: 90 },
      pettyCash,
      "whatsapp",
    );
    expect(zoho.created[0].amount).toBe(1180);
    expect(zoho.created[0].tax_id).toBeUndefined();
    expect(r.gstInCost).toBe(180);
    expect(r.message).toContain("The GST (₹180.00) is part of the cost");
  });

  it("adds a purchase with no vendor named, without a vendor", async () => {
    await recordPurchaseInZoho(
      conn,
      { ...hardware, vendorName: undefined, categoryDescription: "fuel" },
      pettyCash,
      "whatsapp",
    );
    expect(zoho.newVendors).toEqual([]);
    expect(zoho.created[0]).toMatchObject({ account_id: "e2", vendor_id: undefined });
  });

  it("explains what Zoho refused", async () => {
    zoho.fail = new ZohoApiError(
      "POST",
      "/expenses",
      400,
      JSON.stringify({ code: 4, message: "Paid through account is invalid." }),
    );
    const err = await recordPurchaseInZoho(conn, hardware, pettyCash, "whatsapp").catch((e) => e);
    expect(err).toBeInstanceOf(PurchaseRecordError);
    expect(err.message).toBe(
      "Zoho Books didn't accept the purchase: Paid through account is invalid.",
    );
  });
});
