import { describe, expect, it } from "vitest";
import type { ZohoChartOfAccount, ZohoTax } from "@/lib/zoho/types";
import {
  checkPurchaseInvoice,
  chooseExpenseAccount,
  formatDate,
  gstStateNumber,
  normaliseInvoice,
  type PurchaseInvoice,
  pickPurchaseTax,
  validGstin,
} from "./invoice";

const OURS = "27AABCA1234B1ZH"; // Maharashtra
const VENDOR_MH = "27AAPFU0939F1ZV";
const VENDOR_KA = "29ABCDE1234F1ZW";

/** A correct intra-state invoice: ₹10,000 + 18% GST as CGST + SGST. */
function invoice(over: Partial<PurchaseInvoice> = {}): PurchaseInvoice {
  return {
    isInvoice: true,
    vendorName: "Acme Supplies Pvt Ltd",
    vendorGstin: VENDOR_MH,
    vendorEmail: null,
    buyerName: "AdvertOut",
    buyerGstin: OURS,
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

const business = { gstin: OURS };

describe("checkPurchaseInvoice", () => {
  it("passes a correct invoice with nothing to flag", () => {
    expect(checkPurchaseInvoice(invoice(), business)).toEqual({
      blocking: [],
      warnings: [],
      interState: false,
      tax: 1800,
    });
  });

  it("accepts rounding within a rupee and a printed round-off", () => {
    const r = checkPurchaseInvoice(
      invoice({
        lines: [{ description: "Paper", taxableAmount: 1234.56, gstRate: 18 }],
        subtotal: 1234.56,
        cgst: 111.11,
        sgst: 111.11,
        roundOff: 0.22,
        total: 1457,
      }),
      business,
    );
    expect(r.warnings).toEqual([]);
  });

  it("handles several GST rates on one invoice", () => {
    const r = checkPurchaseInvoice(
      invoice({
        lines: [
          { description: "Snacks", taxableAmount: 1000, gstRate: 5 },
          { description: "Stationery", taxableAmount: 2000, gstRate: 18 },
        ],
        subtotal: 3000,
        cgst: 205,
        sgst: 205,
        total: 3410,
      }),
      business,
    );
    expect(r.warnings).toEqual([]);
  });

  it("flags GST that doesn't match the rates, and a total that doesn't add up", () => {
    const r = checkPurchaseInvoice(invoice({ cgst: 1000, sgst: 1000, total: 11800 }), business);
    expect(r.warnings).toEqual([
      expect.stringMatching(
        /GST doesn't add up: the rates give ₹1,800.00, but ₹2,000.00 is charged/,
      ),
      expect.stringMatching(/total doesn't add up: subtotal and GST come to ₹12,000.00/),
    ]);
    expect(r.blocking).toEqual([]);
  });

  it("flags CGST + SGST from a vendor in another state", () => {
    const r = checkPurchaseInvoice(invoice({ vendorGstin: VENDOR_KA }), business);
    expect(r.interState).toBe(true);
    expect(r.warnings).toEqual([
      "The vendor is in Karnataka and you're in Maharashtra, so it should be IGST, not CGST + SGST.",
    ]);
  });

  it("flags IGST from a vendor in the same state", () => {
    const r = checkPurchaseInvoice(invoice({ cgst: 0, sgst: 0, igst: 1800 }), business);
    expect(r.warnings).toEqual([
      "You and the vendor are both in Maharashtra, so it should be CGST + SGST, not IGST.",
    ]);
  });

  it("accepts IGST across states, using the business's state when it has no GSTIN", () => {
    const r = checkPurchaseInvoice(
      invoice({ vendorGstin: VENDOR_KA, cgst: 0, sgst: 0, igst: 1800, buyerGstin: null }),
      {
        state: "MH",
      },
    );
    expect(r).toMatchObject({ warnings: [], interState: true });
  });

  it("flags an invalid GSTIN and an invoice billed to someone else's GSTIN", () => {
    const r = checkPurchaseInvoice(
      invoice({ vendorGstin: "27AAPFU0939F1ZX", buyerGstin: VENDOR_KA }),
      business,
    );
    expect(r.warnings).toEqual([
      "The vendor's GSTIN 27AAPFU0939F1ZX isn't valid, so you can't claim ITC on it.",
      `It's billed to GSTIN ${VENDOR_KA}, not yours (${OURS}), so you can't claim ITC on it.`,
    ]);
  });

  it("flags GST without a vendor GSTIN, a missing invoice number and unequal CGST/SGST", () => {
    const r = checkPurchaseInvoice(
      invoice({ vendorGstin: null, invoiceNumber: null, cgst: 1000, sgst: 800 }),
      business,
    );
    expect(r.warnings).toEqual([
      "GST is charged but the vendor's GSTIN isn't on the invoice.",
      "There's no invoice number on it.",
      "CGST and SGST should be equal, but they aren't.",
    ]);
  });

  it("flags a rate that isn't a GST rate", () => {
    const r = checkPurchaseInvoice(
      invoice({
        lines: [{ description: "x", taxableAmount: 10000, gstRate: 17 }],
        cgst: 850,
        sgst: 850,
        total: 11700,
      }),
      business,
    );
    expect(r.warnings).toEqual(["17% isn't a GST rate."]);
  });

  it("won't add a foreign-currency invoice or one without a total", () => {
    expect(checkPurchaseInvoice(invoice({ currency: "USD" }), business).blocking).toEqual([
      "It's in USD; pency.ai only adds rupee bills, so add this one in Zoho.",
    ]);
    expect(checkPurchaseInvoice(invoice({ total: null }), business).blocking).toEqual([
      "I couldn't read the invoice total.",
    ]);
  });
});

describe("normaliseInvoice", () => {
  it("squashes GSTINs and makes one line from the subtotal when none was read", () => {
    const n = normaliseInvoice(
      invoice({
        vendorGstin: "27 aapfu 0939 f1zv",
        lines: [],
        currency: " inr ",
        invoiceNumber: "  ",
      }),
    );
    expect(n.vendorGstin).toBe(VENDOR_MH);
    expect(n.currency).toBe("INR");
    expect(n.invoiceNumber).toBeNull();
    expect(n.lines).toEqual([
      { description: "Purchase from Acme Supplies Pvt Ltd", taxableAmount: 10000, gstRate: 18 },
    ]);
  });
});

describe("GST states and GSTINs", () => {
  it("finds a state's number from a GSTIN, a code or a name", () => {
    expect(gstStateNumber(VENDOR_KA)).toBe("29");
    expect(gstStateNumber("27")).toBe("27");
    expect(gstStateNumber("MH")).toBe("27");
    expect(gstStateNumber("karnataka")).toBe("29");
    expect(gstStateNumber("Atlantis")).toBeNull();
    expect(gstStateNumber(null)).toBeNull();
  });

  it("checks a GSTIN's shape, state and check digit", () => {
    expect(validGstin(VENDOR_MH)).toBe(true);
    expect(validGstin("27AAPFU0939F1ZX")).toBe(false);
    expect(validGstin("99AAPFU0939F1ZV")).toBe(false);
    expect(validGstin("27AAPFU0939F1Z")).toBe(false);
  });
});

const account = (name: string, type = "expense", id = name): ZohoChartOfAccount => ({
  account_id: id,
  account_name: name,
  account_type: type,
});

describe("chooseExpenseAccount", () => {
  const accounts = [
    account("Sales", "income"),
    account("Office Supplies"),
    account("IT and Internet Expenses"),
    account("Other Expenses"),
    account("Cost of Goods Sold", "cost_of_goods_sold"),
  ];

  it("takes the model's pick when it names a real expense account", () => {
    expect(chooseExpenseAccount(accounts, "office supplies")?.account_name).toBe("Office Supplies");
    expect(chooseExpenseAccount(accounts, "Cost of Goods Sold")?.account_name).toBe(
      "Cost of Goods Sold",
    );
  });

  it("matches a category by its words, and never picks an income account", () => {
    expect(chooseExpenseAccount(accounts, "Internet subscription")?.account_name).toBe(
      "IT and Internet Expenses",
    );
    expect(chooseExpenseAccount(accounts, "Sales")?.account_name).toBe("Other Expenses");
  });

  it("falls back to Other Expenses, then the first expense account", () => {
    expect(chooseExpenseAccount(accounts, null)?.account_name).toBe("Other Expenses");
    expect(chooseExpenseAccount([account("Rent")], "Travel")?.account_name).toBe("Rent");
    expect(chooseExpenseAccount([account("Sales", "income")], "Travel")).toBeNull();
  });
});

describe("pickPurchaseTax", () => {
  const taxes: ZohoTax[] = [
    { tax_id: "g18", tax_name: "GST18", tax_percentage: 18, tax_type: "tax_group" },
    {
      tax_id: "i18",
      tax_name: "IGST18",
      tax_percentage: 18,
      tax_type: "tax",
      tax_specific_type: "igst",
    },
    {
      tax_id: "c9",
      tax_name: "CGST9",
      tax_percentage: 9,
      tax_type: "tax",
      tax_specific_type: "cgst",
    },
  ];

  it("uses IGST across states and the CGST + SGST group within one", () => {
    expect(pickPurchaseTax(taxes, 18, true)?.tax_id).toBe("i18");
    expect(pickPurchaseTax(taxes, 18, false)?.tax_id).toBe("g18");
    expect(pickPurchaseTax(taxes, 5, false)).toBeNull();
  });
});

describe("formatDate", () => {
  it("writes an ISO date the Indian way", () => {
    expect(formatDate("2026-12-14")).toBe("14 Dec 2026");
    expect(formatDate("14/12/2026")).toBe("14/12/2026");
    expect(formatDate(null)).toBeNull();
  });
});
