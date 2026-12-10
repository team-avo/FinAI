import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ZohoInvoiceComment } from "@/lib/zoho/types";

const listZohoInvoiceComments = vi.hoisted(() => vi.fn());
const getFreshConnection = vi.hoisted(() => vi.fn());
const rows = vi.hoisted(() => ({ current: [] as unknown[] }));
const saved = vi.hoisted(() => vi.fn());

vi.mock("@/lib/zoho/invoices", () => ({ listZohoInvoiceComments }));
vi.mock("@/lib/zoho/auth", () => ({ getFreshConnection }));
vi.mock("@/lib/db/client", () => {
  const select = {
    from: () => select,
    where: () => select,
    orderBy: () => select,
    limit: async () => rows.current,
  };
  return {
    db: {
      select: () => select,
      update: () => ({
        set: (v: { payload: unknown }) => ({ where: async () => saved(v.payload) }),
      }),
    },
  };
});

import { checkInvoiceBounces, latestBounce, zohoInvoiceUrl } from "./bounces";

// Entries as Zoho Books returned them for INV-000002 on 9 Dec 2026, newest first.
const created: ZohoInvoiceComment = {
  comment_id: "4455621000000043004",
  description: "Invoice created for ₹1,181.18",
  operation_type: "Added",
  transaction_type: "invoice",
};
const emailed: ZohoInvoiceComment = {
  comment_id: "4455621000000058010",
  description: "Invoice emailed to sunrise@example.com",
  operation_type: "Updated",
  transaction_type: "email",
};
const bounced: ZohoInvoiceComment = {
  comment_id: "4455621000000059003",
  description: "Email bounced for invoice sent to sunrise@example.com",
  comment_type: "system",
  operation_type: "mail_hard_bounce",
  transaction_type: "email",
};
const resent: ZohoInvoiceComment = {
  comment_id: "4455621000000061001",
  description: "Invoice emailed to accounts@sunrise.test",
  operation_type: "Updated",
  transaction_type: "email",
};

describe("latestBounce", () => {
  it("flags an invoice whose latest email bounced, with the address", () => {
    expect(latestBounce([bounced, emailed, created])).toEqual({ to: "sunrise@example.com" });
  });

  it("follows Zoho's newest-first order, not its ids", () => {
    // INV-000003 on 9 Dec: both at 3:48 AM, and the bounce has the smaller id.
    const bounce = { ...bounced, comment_id: "4455621000000041011" };
    const send = { ...emailed, comment_id: "4455621000000046018" };
    expect(latestBounce([bounce, send, created])).toEqual({ to: "sunrise@example.com" });
  });

  it("clears once a later email got through", () => {
    expect(latestBounce([resent, bounced, emailed, created])).toBeNull();
  });

  it("ignores invoices that were never emailed or didn't bounce", () => {
    expect(latestBounce([created])).toBeNull();
    expect(latestBounce([emailed, created])).toBeNull();
    expect(latestBounce([])).toBeNull();
  });

  it("still flags a bounce when Zoho doesn't name the address", () => {
    expect(latestBounce([{ ...bounced, description: "Email bounced" }])).toEqual({ to: null });
  });
});

describe("zohoInvoiceUrl", () => {
  it("links to Zoho Books in the account's region", () => {
    expect(zohoInvoiceUrl("https://www.zohoapis.in", "600", "i1")).toBe(
      "https://books.zoho.in/app/600#/invoices/i1",
    );
    expect(zohoInvoiceUrl("https://www.zohoapis.com", "600", "i1")).toBe(
      "https://books.zoho.com/app/600#/invoices/i1",
    );
    expect(zohoInvoiceUrl(null, "600", "i1")).toBe("https://books.zoho.in/app/600#/invoices/i1");
  });
});

describe("checkInvoiceBounces", () => {
  const now = new Date("2026-12-09T10:00:00Z");
  const conn = { id: "c1", apiDomain: "https://www.zohoapis.in", zohoOrgId: "600" };
  const row = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    status: "approved",
    payload: {
      zohoConnectionId: "c1",
      zohoInvoiceId: `z-${id}`,
      invoiceNumber: `INV-${id}`,
      customerName: "Sunrise Dental",
      ...extra,
    },
  });

  beforeEach(() => {
    vi.clearAllMocks();
    getFreshConnection.mockResolvedValue(conn);
  });

  it("saves and returns a new bounce", async () => {
    rows.current = [row("1")];
    listZohoInvoiceComments.mockResolvedValue([bounced, emailed, created]);

    const result = await checkInvoiceBounces("org", now);

    expect(result).toEqual([
      {
        id: "1",
        invoiceNumber: "INV-1",
        customerName: "Sunrise Dental",
        bouncedTo: "sunrise@example.com",
        zohoUrl: "https://books.zoho.in/app/600#/invoices/z-1",
      },
    ]);
    expect(saved).toHaveBeenCalledWith(
      expect.objectContaining({
        invoiceNumber: "INV-1",
        emailBounce: { to: "sunrise@example.com", foundAt: now.toISOString() },
      }),
    );
  });

  it("clears a saved bounce once the invoice was resent from Zoho", async () => {
    rows.current = [row("1", { emailBounce: { to: "sunrise@example.com", foundAt: "x" } })];
    listZohoInvoiceComments.mockResolvedValue([resent, bounced, emailed, created]);

    expect(await checkInvoiceBounces("org", now)).toEqual([]);
    const payload = saved.mock.calls[0][0];
    expect(payload).not.toHaveProperty("emailBounce");
    expect(payload).toMatchObject({ invoiceNumber: "INV-1" });
  });

  it("doesn't write when nothing changed", async () => {
    rows.current = [
      row("1"),
      row("2", { emailBounce: { to: "sunrise@example.com", foundAt: "x" } }),
    ];
    listZohoInvoiceComments.mockImplementation(async (_c: unknown, id: string) =>
      id === "z-1" ? [emailed, created] : [bounced, emailed, created],
    );

    const result = await checkInvoiceBounces("org", now);

    expect(result.map((r) => r.id)).toEqual(["2"]);
    expect(saved).not.toHaveBeenCalled();
  });

  it("keeps a saved bounce when Zoho can't be checked", async () => {
    rows.current = [row("1", { emailBounce: { to: "sunrise@example.com", foundAt: "x" } })];
    getFreshConnection.mockRejectedValue(new Error("Zoho connection not found"));

    const result = await checkInvoiceBounces("org", now);

    expect(result).toEqual([expect.objectContaining({ id: "1", zohoUrl: null })]);
    expect(listZohoInvoiceComments).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
  });

  it("keeps going when one invoice's history fails to load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    rows.current = [row("1"), row("2")];
    listZohoInvoiceComments.mockImplementation(async (_c: unknown, id: string) => {
      if (id === "z-1") throw new Error("Zoho 500");
      return [bounced, emailed];
    });

    const result = await checkInvoiceBounces("org", now);

    expect(result.map((r) => r.id)).toEqual(["2"]);
    expect(getFreshConnection).toHaveBeenCalledTimes(1);
  });
});
