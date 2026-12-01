import { describe, expect, it } from "vitest";
import type { InvoiceSendPayload } from "./execute";
import { resolveInvoiceEdit } from "./invoice-edit";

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
