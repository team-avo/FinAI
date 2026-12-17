import { describe, expect, it } from "vitest";
import { toInvoiceRecord } from "@/lib/zoho/aggregator";
import type { ZohoInvoice } from "@/lib/zoho/types";
import { zohoInvoiceDetail } from "./invoice-detail";

const base: ZohoInvoice = {
  invoice_id: "1234567000000098001",
  invoice_number: "INV-000014",
  customer_id: "c1",
  customer_name: "Kartik10",
  date: "2026-12-15",
  due_date: "2026-12-15",
  status: "overdue",
  total: 12980,
  balance: 12980,
};

describe("zohoInvoiceDetail", () => {
  it("lists the lines, Zoho's tax rows and the payments", () => {
    const z: ZohoInvoice = {
      ...base,
      status: "partially_paid",
      balance: 2980,
      payment_made: 10000,
      sub_total: 11000,
      place_of_supply: "UP",
      gst_no: "09AAKCT4821M1ZT",
      line_items: [
        {
          name: "Website retainer",
          description: "December",
          hsn_or_sac: "998314",
          quantity: 1,
          rate: 11000,
          tax_name: "GST18",
          tax_percentage: 18,
          item_total: 11000,
        },
      ],
      taxes: [
        { tax_name: "CGST9 (9%)", tax_amount: 990 },
        { tax_name: "SGST9 (9%)", tax_amount: 990 },
      ],
      payments: [
        {
          date: "2026-12-16",
          amount: 10000,
          payment_mode: "Bank Transfer",
          reference_number: "UTR1",
        },
      ],
    };
    const d = zohoInvoiceDetail(z, toInvoiceRecord(z));
    expect(d.source).toBe("zoho");
    expect(d.record.status).toBe("partial");
    expect(d.record.amountDue).toBe(2980);
    expect(d.lines).toEqual([
      {
        name: "Website retainer",
        description: "December",
        hsnSac: "998314",
        quantity: 1,
        rate: 11000,
        tax: "GST18",
        amount: 11000,
      },
    ]);
    expect(d.subtotal).toBe(11000);
    expect(d.taxes).toEqual([
      { name: "CGST9 (9%)", amount: 990 },
      { name: "SGST9 (9%)", amount: 990 },
    ]);
    expect(d.payments).toEqual([
      { date: "2026-12-16", amount: 10000, mode: "Bank Transfer", reference: "UTR1" },
    ]);
    expect(d.customerGstin).toBe("09AAKCT4821M1ZT");
    expect(d.placeOfSupply).toBe("UP");
  });

  it("falls back to the GST totals and works out what it can when Zoho leaves fields out", () => {
    const z: ZohoInvoice = {
      ...base,
      igst_total: 1980,
      line_items: [{ description: "Design work", rate: 5500, quantity: 2 }],
    };
    const d = zohoInvoiceDetail(z, toInvoiceRecord(z));
    expect(d.lines[0]).toMatchObject({
      name: "Design work",
      description: null,
      quantity: 2,
      amount: 11000,
      tax: null,
    });
    expect(d.taxes).toEqual([{ name: "IGST", amount: 1980 }]);
    expect(d.subtotal).toBe(11000);
    expect(d.payments).toEqual([]);
    expect(d.notes).toBeNull();
  });
});
