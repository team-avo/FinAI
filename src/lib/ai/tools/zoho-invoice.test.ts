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
const company = vi.hoisted(() => ({ gstRates: null as number[] | null }));

vi.mock("@/lib/zoho/invoices", () => zoho);
vi.mock("@/lib/books", () => ({
  zohoBooks: async () => ({ id: "c1" }),
  notInZohoBooks: async () => "",
}));
vi.mock("@/lib/approvals/enqueue", () => ({ enqueueApproval }));
vi.mock("@/lib/trpc/routers/activity", () => ({ logActivity: async () => {} }));
vi.mock("@/lib/whatsapp/client", () => ({}));
vi.mock("@/lib/org-gst-rates", () => ({ getOrgGstRates: async () => company.gstRates }));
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
  company.gstRates = null;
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

describe("draftZohoInvoice GST rate", () => {
  beforeEach(() => {
    rows.approvals = [];
    zoho.listZohoTaxes.mockResolvedValue([
      {
        tax_id: "i5",
        tax_name: "IGST5",
        tax_percentage: 5,
        tax_type: "tax",
        tax_specific_type: "igst",
      },
      {
        tax_id: "i18",
        tax_name: "IGST18",
        tax_percentage: 18,
        tax_type: "tax",
        tax_specific_type: "igst",
      },
    ]);
  });

  const taxId = () => zoho.createZohoDraftInvoice.mock.calls[0][1].lines[0].taxId;

  it("uses the company's only rate when the user names none", async () => {
    company.gstRates = [0, 5];
    expect(await run(request)).toMatch(/^Drafted INV-000006/);
    expect(taxId()).toBe("i5");
  });

  it("asks which rate when the company charges several and none is 18%", async () => {
    company.gstRates = [5, 40];
    const reply = await run(request);
    expect(reply).toContain("this company charges GST at 5% and 40%");
    expect(zoho.createZohoDraftInvoice).not.toHaveBeenCalled();
  });

  it("asks before using a rate the company doesn't charge, then drafts once confirmed", async () => {
    company.gstRates = [5];
    const reply = await run({ ...request, gstRate: 18 });
    expect(reply).toContain("18% isn't one of the GST rates this company charges (5%");
    expect(zoho.createZohoDraftInvoice).not.toHaveBeenCalled();

    expect(await run({ ...request, gstRate: 18, gstRateConfirmed: true })).toMatch(/^Drafted/);
    expect(taxId()).toBe("i18");
  });

  it("asks nothing about the rate when there's no GST", async () => {
    company.gstRates = [5, 40];
    zoho.getZohoContact.mockResolvedValue({
      contact_id: "sunrise",
      contact_name: "Sunrise Dental Clinic",
      gst_treatment: "overseas",
    });
    expect(await run(request)).toMatch(/^Drafted/);
  });
});
