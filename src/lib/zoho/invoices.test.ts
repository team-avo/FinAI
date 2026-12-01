import { afterEach, describe, expect, it, vi } from "vitest";
import type { ZohoConnection } from "@/lib/db/schema";

const zohoFetch = vi.fn();
vi.mock("./client", () => ({
  zohoFetch: (...a: unknown[]) => zohoFetch(...a),
  zohoFetchBinary: vi.fn(),
}));

import { listZohoCustomers, updateZohoDraftInvoice } from "./invoices";

const conn = { id: "c1" } as unknown as ZohoConnection;

afterEach(() => zohoFetch.mockReset());

describe("updateZohoDraftInvoice", () => {
  it("PUTs the new customer and single line, and returns the refreshed invoice", async () => {
    zohoFetch.mockResolvedValue({ invoice: { invoice_id: "i1", total: 30000 } });
    const out = await updateZohoDraftInvoice(conn, "i1", {
      customerId: "cust2",
      lines: [{ name: "consulting", rate: 30000 }],
    });
    expect(out.total).toBe(30000);
    const [, path, opts] = zohoFetch.mock.calls[0];
    expect(path).toBe("/invoices/i1");
    expect(opts.method).toBe("PUT");
    expect(opts.body.customer_id).toBe("cust2");
    expect(opts.body.line_items).toEqual([
      { name: "consulting", description: undefined, rate: 30000, quantity: 1 },
    ]);
  });

  it("omits customer_id and line_items when not provided", async () => {
    zohoFetch.mockResolvedValue({ invoice: { invoice_id: "i1" } });
    await updateZohoDraftInvoice(conn, "i1", { notes: "hi" });
    const [, , opts] = zohoFetch.mock.calls[0];
    expect(opts.body.customer_id).toBeUndefined();
    expect(opts.body.line_items).toBeUndefined();
    expect(opts.body.notes).toBe("hi");
  });
});

describe("listZohoCustomers", () => {
  it("returns only customer/both contacts", async () => {
    zohoFetch.mockResolvedValue({
      contacts: [
        { contact_id: "a", contact_name: "Acme", contact_type: "customer" },
        { contact_id: "b", contact_name: "Supplier", contact_type: "vendor" },
        { contact_id: "c", contact_name: "Both Co", contact_type: "both" },
      ],
    });
    const out = await listZohoCustomers(conn);
    expect(out.map((c) => c.contact_id)).toEqual(["a", "c"]);
    const [, path, opts] = zohoFetch.mock.calls[0];
    expect(path).toBe("/contacts");
    expect(opts.query).toMatchObject({ status: "active" });
  });
});
