import { describe, expect, it } from "vitest";
import type { InvoiceSendPayload } from "./execute";
import { resolveInvoiceEdit, resolveInvoiceLines } from "./invoice-edit";

const base: InvoiceSendPayload = {
  zohoConnectionId: "c1",
  zohoInvoiceId: "i1",
  invoiceNumber: "INV-000001",
  customerId: "cust1",
  customerName: "Evolution Medical",
  customerEmail: "a@b.com",
  description: "software services",
  total: 25000,
};

describe("resolveInvoiceEdit", () => {
  it("changes only the amount, keeping the stored description", () => {
    const r = resolveInvoiceEdit({ payload: base, input: { amount: 30000 } });
    expect(r.amount).toBe(30000);
    expect(r.description).toBe("software services");
    expect(r.line).toEqual({ name: "software services", rate: 30000 });
    expect(r.customerChanged).toBe(false);
    expect(r.customerId).toBe("cust1");
  });

  it("changes the description, keeping the amount (from total)", () => {
    const r = resolveInvoiceEdit({ payload: base, input: { description: "consulting" } });
    expect(r.line).toEqual({ name: "consulting", rate: 25000 });
  });

  it("flags a customer change", () => {
    const r = resolveInvoiceEdit({ payload: base, input: { customerId: "cust2" } });
    expect(r.customerChanged).toBe(true);
    expect(r.customerId).toBe("cust2");
  });

  it("uses fallbackDescription when the payload has none and description isn't edited", () => {
    const { description: _d, ...noDesc } = base;
    const r = resolveInvoiceEdit({
      payload: noDesc,
      input: { amount: 40000 },
      fallbackDescription: "live desc",
    });
    expect(r.line).toEqual({ name: "live desc", rate: 40000 });
  });

  it("throws on an empty edit", () => {
    expect(() => resolveInvoiceEdit({ payload: base, input: {} })).toThrow(/nothing to change/i);
  });

  it("throws on a non-positive or non-finite amount", () => {
    expect(() => resolveInvoiceEdit({ payload: base, input: { amount: 0 } })).toThrow(/amount/i);
    expect(() => resolveInvoiceEdit({ payload: base, input: { amount: -5 } })).toThrow(/amount/i);
    expect(() => resolveInvoiceEdit({ payload: base, input: { amount: Number.NaN } })).toThrow(
      /amount/i,
    );
  });

  it("falls back to fallbackDescription when the stored description is an empty string", () => {
    const r = resolveInvoiceEdit({
      payload: { ...base, description: "" },
      input: { amount: 40000 },
      fallbackDescription: "live desc",
    });
    expect(r.line).toEqual({ name: "live desc", rate: 40000 });
  });

  it("throws when no description can be resolved", () => {
    const { description: _d, ...noDesc } = base;
    expect(() => resolveInvoiceEdit({ payload: noDesc, input: { amount: 40000 } })).toThrow(
      /description/i,
    );
  });

  it("throws on a blank description edit", () => {
    expect(() => resolveInvoiceEdit({ payload: base, input: { description: "   " } })).toThrow(
      /description/i,
    );
  });
});

describe("resolveInvoiceLines", () => {
  const live = [
    {
      line_item_id: "L1",
      name: "Photo shoot",
      rate: 5000,
      quantity: 1,
      tax_id: "igst18",
      hsn_or_sac: "998386",
    },
    { line_item_id: "L2", name: "Editing", rate: 1500, quantity: 2, tax_id: "igst5" },
  ];

  it("updates kept lines in place, with their own GST and SAC code", () => {
    const { lines, description } = resolveInvoiceLines(
      [
        { lineItemId: "L1", name: " Photo shoot (half day) ", quantity: 1, rate: 4000 },
        {
          lineItemId: "L2",
          name: "Editing",
          description: " 10 photos ",
          quantity: 2.5,
          rate: 1500.555,
        },
      ],
      live,
    );
    expect(lines).toEqual([
      {
        lineItemId: "L1",
        name: "Photo shoot (half day)",
        description: undefined,
        quantity: 1,
        rate: 4000,
        taxId: "igst18",
        hsnOrSac: "998386",
      },
      {
        lineItemId: "L2",
        name: "Editing",
        description: "10 photos",
        quantity: 2.5,
        rate: 1500.56,
        taxId: "igst5",
        hsnOrSac: undefined,
      },
    ]);
    expect(description).toBe("Photo shoot (half day)");
  });

  it("deletes a line left out, and gives a new line the first line's GST", () => {
    const { lines } = resolveInvoiceLines(
      [
        { lineItemId: "L2", name: "Editing", quantity: 2, rate: 1500 },
        { name: "Travel", quantity: 1, rate: 800 },
      ],
      live,
    );
    expect(lines.map((l) => [l.lineItemId, l.name, l.taxId])).toEqual([
      ["L2", "Editing", "igst5"],
      [undefined, "Travel", "igst18"],
    ]);
  });

  it("treats an id Zoho doesn't know as a new line", () => {
    const { lines } = resolveInvoiceLines(
      [{ lineItemId: "forged", name: "Extra", quantity: 1, rate: 10 }],
      live,
    );
    expect(lines[0]).toMatchObject({ lineItemId: undefined, taxId: "igst18" });
    expect(lines[0].hsnOrSac).toBeUndefined();
  });

  it("refuses an empty invoice, a blank name, and a zero quantity or rate", () => {
    expect(() => resolveInvoiceLines([], live)).toThrow("An invoice needs at least one item.");
    expect(() => resolveInvoiceLines([{ name: " ", quantity: 1, rate: 5 }], live)).toThrow(
      "Item 1 needs a name.",
    );
    expect(() =>
      resolveInvoiceLines(
        [
          { name: "A", quantity: 1, rate: 5 },
          { name: "B", quantity: 0, rate: 5 },
        ],
        live,
      ),
    ).toThrow("Item 2: the quantity must be more than zero.");
    expect(() => resolveInvoiceLines([{ name: "A", quantity: 1, rate: Number.NaN }], live)).toThrow(
      "Item 1: the rate must be more than zero.",
    );
  });
});
