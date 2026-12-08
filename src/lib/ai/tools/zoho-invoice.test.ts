import { beforeEach, describe, expect, it, vi } from "vitest";

const zoho = vi.hoisted(() => ({
  getZohoContact: vi.fn(),
  getZohoOrganisationState: vi.fn(),
  listZohoTaxes: vi.fn(),
  createZohoDraftInvoice: vi.fn(),
  resolveZohoCustomer: vi.fn(),
  getZohoInvoicePdf: vi.fn(),
}));
const rows = vi.hoisted(() => ({ approvals: [] as unknown[], users: [] as unknown[] }));
const enqueueApproval = vi.hoisted(() => vi.fn());

vi.mock("@/lib/zoho/invoices", () => zoho);
vi.mock("@/lib/zoho/auth", () => ({ findConnectionForUserOrg: async () => ({ id: "c1" }) }));
vi.mock("@/lib/approvals/enqueue", () => ({ enqueueApproval }));
vi.mock("@/lib/trpc/routers/activity", () => ({ logActivity: async () => {} }));
vi.mock("@/lib/whatsapp/client", () => ({}));
vi.mock("@/lib/db/client", async () => {
  const schema = await import("@/lib/db/schema");
  return {
    db: {
      select: () => ({
        from: (table: unknown) => ({
          where: async () => (table === schema.users ? rows.users : rows.approvals),
        }),
      }),
    },
  };
});

import { buildDraftZohoInvoice } from "./zoho-invoice";

const run = (input: Record<string, unknown>) =>
  // biome-ignore lint/suspicious/noExplicitAny: calling the tool's execute directly
  (buildDraftZohoInvoice({ orgId: "org1", userId: "u-bala" }).execute as any)(input, {
    toolCallId: "t",
    messages: [],
  }) as Promise<string>;

const request = {
  customerName: "Sunrise Dental Clinic",
  customerId: "sunrise",
  amount: 25000,
  description: "social media marketing for the month of November",
};

beforeEach(() => {
  vi.resetAllMocks();
  zoho.getZohoContact.mockResolvedValue({
    contact_id: "sunrise",
    contact_name: "Sunrise Dental Clinic",
    email: "a@example.com",
    gst_treatment: "business_gst",
    place_of_contact: "MH",
  });
  zoho.getZohoOrganisationState.mockResolvedValue("Tamil Nadu");
  zoho.listZohoTaxes.mockResolvedValue([
    {
      tax_id: "i18",
      tax_name: "IGST18",
      tax_percentage: 18,
      tax_type: "tax",
      tax_specific_type: "igst",
    },
  ]);
  zoho.createZohoDraftInvoice.mockResolvedValue({
    invoice_id: "z1",
    invoice_number: "INV-000006",
    total: 29500,
    sub_total: 25000,
  });
  enqueueApproval.mockResolvedValue({ id: "a1" });
  rows.users = [{ name: "Bala" }];
  rows.approvals = [
    {
      status: "pending",
      createdAt: new Date(Date.now() - 50 * 3600_000),
      payload: {
        invoiceNumber: "INV-000005",
        customerId: "sunrise",
        description: "Social media marketing – November 2026",
        amount: 25000,
        requestedBy: "Khush",
      },
    },
  ];
});

describe("draftZohoInvoice duplicate check", () => {
  it("stops before drafting and says who asked first", async () => {
    const reply = await run(request);
    expect(reply).toMatch(/^Not drafted yet: FinAI's duplicate check found/);
    expect(reply).toContain('Khush asked for "Social media marketing – November 2026"');
    expect(reply).toContain("INV-000005, pending. Matched on: same work for the same client.");
    expect(zoho.createZohoDraftInvoice).not.toHaveBeenCalled();
  });

  it("drafts once the user confirms it's separate, and records who asked", async () => {
    const reply = await run({ ...request, confirmedNotDuplicate: true });
    expect(reply).toMatch(/^Drafted INV-000006/);
    expect(zoho.createZohoDraftInvoice).toHaveBeenCalledOnce();
    expect(enqueueApproval.mock.calls[0][0].payload).toMatchObject({
      requestedBy: "Bala",
      amount: 25000,
      total: 29500,
    });
  });

  it("drafts straight away when nothing similar exists", async () => {
    rows.approvals = [];
    expect(await run(request)).toMatch(/^Drafted INV-000006/);
    expect(zoho.createZohoDraftInvoice.mock.calls[0][1].lines[0]).toMatchObject({ taxId: "i18" });
  });
});
