import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InvoiceSendPayload } from "./execute";

const zoho = vi.hoisted(() => ({
  getZohoInvoice: vi.fn(),
  emailZohoInvoice: vi.fn(),
  listZohoCustomers: vi.fn(),
}));
const savedPayload = vi.hoisted(() => vi.fn());

vi.mock("@/lib/zoho/invoices", () => zoho);
vi.mock("@/lib/zoho/auth", () => ({ getFreshConnection: async () => ({ id: "c1" }) }));
vi.mock("@/lib/db/client", () => ({
  db: {
    update: () => ({
      set: (v: { payload: unknown }) => ({ where: async () => savedPayload(v.payload) }),
    }),
  },
}));

import { ZohoApiError } from "@/lib/zoho/client";
import { sendApprovedInvoice } from "./send-invoice";

const payload: InvoiceSendPayload = {
  zohoConnectionId: "c1",
  zohoInvoiceId: "i1",
  invoiceNumber: "INV-1",
  customerId: "alpha",
  customerName: "Alpha",
  customerEmail: "alpha@client.test",
  description: "software services",
  amount: 25000,
  total: 25000,
};
const draft = {
  invoice_id: "i1",
  customer_id: "alpha",
  customer_name: "Alpha",
  status: "draft",
  total: 25000,
  line_items: [{ name: "software services", rate: 25000, quantity: 1 }],
};
const contacts = [
  { contact_id: "alpha", contact_name: "Alpha", email: "alpha@client.test" },
  { contact_id: "beta", contact_name: "Beta", email: "beta@client.test" },
];

beforeEach(() => {
  vi.resetAllMocks();
  zoho.getZohoInvoice.mockResolvedValue(draft);
  zoho.emailZohoInvoice.mockResolvedValue(undefined);
  zoho.listZohoCustomers.mockResolvedValue(contacts);
});

describe("sendApprovedInvoice", () => {
  it("emails a matching draft to the reviewed client", async () => {
    const r = await sendApprovedInvoice("a1", payload);
    expect(r).toMatchObject({ emailed: true, alreadySent: false });
    expect(zoho.emailZohoInvoice).toHaveBeenCalledTimes(1);
    expect(zoho.emailZohoInvoice).toHaveBeenCalledWith({ id: "c1" }, "i1", {
      toMailIds: ["alpha@client.test"],
    });
  });

  it.each([
    "sent",
    "viewed",
    "overdue",
    "partially_paid",
    "paid",
  ])("doesn't email an invoice Zoho already shows as %s", async (status) => {
    zoho.getZohoInvoice.mockResolvedValue({ ...draft, status });
    const r = await sendApprovedInvoice("a1", payload);
    expect(r).toMatchObject({ emailed: false, alreadySent: true });
    expect(zoho.emailZohoInvoice).not.toHaveBeenCalled();
  });

  it("refuses a voided invoice", async () => {
    zoho.getZohoInvoice.mockResolvedValue({ ...draft, status: "void" });
    await expect(sendApprovedInvoice("a1", payload)).rejects.toThrow(/voided in Zoho/);
    expect(zoho.emailZohoInvoice).not.toHaveBeenCalled();
  });

  it("never emails when Zoho has a different client, and refreshes the card instead", async () => {
    zoho.getZohoInvoice.mockResolvedValue({
      ...draft,
      customer_id: "beta",
      customer_name: "Beta",
      total: 29500,
    });
    await expect(sendApprovedInvoice("a1", payload)).rejects.toThrow(/no longer matches/);
    expect(zoho.emailZohoInvoice).not.toHaveBeenCalled();
    expect(savedPayload).toHaveBeenCalledWith(
      expect.objectContaining({
        customerId: "beta",
        customerName: "Beta",
        customerEmail: "beta@client.test",
        amount: 25000,
        total: 29500,
        lastEditedAt: expect.any(String),
      }),
    );
  });

  it("never emails when the total changed in Zoho", async () => {
    zoho.getZohoInvoice.mockResolvedValue({ ...draft, total: 30000 });
    await expect(sendApprovedInvoice("a1", payload)).rejects.toThrow(/no longer matches/);
    expect(zoho.emailZohoInvoice).not.toHaveBeenCalled();
  });

  it("counts a lost reply as sent when Zoho shows the invoice went out", async () => {
    zoho.getZohoInvoice
      .mockResolvedValueOnce(draft)
      .mockResolvedValueOnce({ ...draft, status: "sent" });
    zoho.emailZohoInvoice.mockRejectedValue(new ZohoApiError("POST", "/x", 504, "<html>"));
    await expect(sendApprovedInvoice("a1", payload)).resolves.toMatchObject({ emailed: true });
  });

  it("doesn't send again after a lost reply that couldn't be checked", async () => {
    zoho.getZohoInvoice
      .mockResolvedValueOnce(draft)
      .mockRejectedValueOnce(new Error("Zoho down"))
      .mockResolvedValue({ ...draft, status: "sent" });
    zoho.emailZohoInvoice.mockRejectedValue(new ZohoApiError("POST", "/x", 504, ""));

    await expect(sendApprovedInvoice("a1", payload)).rejects.toThrow(/didn't confirm/);
    await expect(sendApprovedInvoice("a1", payload)).resolves.toMatchObject({ alreadySent: true });
    expect(zoho.emailZohoInvoice).toHaveBeenCalledTimes(1);
  });

  it("reports Zoho's own reason when the send is refused", async () => {
    zoho.emailZohoInvoice.mockRejectedValue(
      new ZohoApiError("POST", "/x", 400, '{"code":1,"message":"Daily limit reached"}'),
    );
    await expect(sendApprovedInvoice("a1", payload)).rejects.toThrow(
      /INV-1 wasn't sent\. Zoho said: "Daily limit reached"/,
    );
  });

  it("explains a missing email address without calling send", async () => {
    zoho.listZohoCustomers.mockResolvedValue([{ contact_id: "alpha", contact_name: "Alpha" }]);
    await expect(sendApprovedInvoice("a1", { ...payload, customerEmail: null })).rejects.toThrow(
      /Alpha has no email address in Zoho/,
    );
    expect(zoho.emailZohoInvoice).not.toHaveBeenCalled();
  });

  it("uses an email address added in Zoho after drafting", async () => {
    await sendApprovedInvoice("a1", { ...payload, customerEmail: null });
    expect(zoho.emailZohoInvoice).toHaveBeenCalledWith({ id: "c1" }, "i1", {
      toMailIds: ["alpha@client.test"],
    });
  });
});
