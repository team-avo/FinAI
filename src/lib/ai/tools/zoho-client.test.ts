import { beforeEach, describe, expect, it, vi } from "vitest";

const zoho = vi.hoisted(() => ({
  listZohoCustomers: vi.fn(),
  createZohoCustomer: vi.fn(),
}));
vi.mock("@/lib/zoho/invoices", () => zoho);
vi.mock("@/lib/books", () => ({
  zohoBooks: async () => ({ id: "c1" }),
  notInZohoBooks: async () => "",
}));
vi.mock("@/lib/trpc/routers/activity", () => ({ logActivity: async () => {} }));

import { buildCreateZohoClient } from "./zoho-client";

const run = (input: Record<string, unknown>) =>
  // biome-ignore lint/suspicious/noExplicitAny: calling the tool's execute directly
  (buildCreateZohoClient({ orgId: "org1", actor: "ai_web" }).execute as any)(input, {
    toolCallId: "t",
    messages: [],
  }) as Promise<string>;

const complete = {
  name: "Sunrise Dental Clinic",
  email: "accounts@sunrisedental.in",
  phone: "9820012345",
  address: "22 MG Road",
  city: "Pune",
  postalCode: "411001",
  gstin: "27AAACS1234F1ZS",
};

beforeEach(() => {
  vi.resetAllMocks();
  zoho.listZohoCustomers.mockResolvedValue([]);
  zoho.createZohoCustomer.mockResolvedValue({ contact_id: "new1", contact_name: complete.name });
});

describe("createZohoClient tool", () => {
  it("asks for everything missing in one go and creates nothing", async () => {
    const reply = await run({ name: "Sunrise Dental", email: "accounts@sunrisedental.in" });
    expect(reply).toMatch(/Ask the user for all of these in one message/);
    expect(reply).toMatch(/missing: phone number/);
    expect(reply).toMatch(/missing: GSTIN/);
    expect(zoho.createZohoCustomer).not.toHaveBeenCalled();
  });

  it("creates the client once every detail is there", async () => {
    const reply = await run(complete);
    expect(zoho.createZohoCustomer).toHaveBeenCalledOnce();
    expect(reply).toBe(
      "Created client in Zoho: Sunrise Dental Clinic · Pune, Maharashtra · GSTIN 27AAACS1234F1ZS · accounts@sunrisedental.in (client id new1).",
    );
  });

  it("reuses an existing client with the same name instead of creating another", async () => {
    zoho.listZohoCustomers.mockResolvedValue([
      {
        contact_id: "old1",
        contact_name: "Sunrise Dental Clinic Pvt Ltd",
        contact_type: "customer",
      },
    ]);
    const reply = await run(complete);
    expect(reply).toMatch(/already exists in Zoho \(client id old1\)/);
    expect(zoho.createZohoCustomer).not.toHaveBeenCalled();
  });

  it("reuses an existing client with the same GSTIN under another name", async () => {
    zoho.listZohoCustomers.mockResolvedValue([
      {
        contact_id: "old2",
        contact_name: "Sunrise Dental",
        gst_no: "27AAACS1234F1ZS",
        contact_type: "customer",
      },
      { contact_id: "old3", contact_name: "Sunrise Dental Pune", contact_type: "customer" },
    ]);
    expect(await run({ ...complete, name: "Sunrise Dental Care" })).toMatch(/client id old2/);
  });

  it("ignores unrelated clients", async () => {
    zoho.listZohoCustomers.mockResolvedValue([
      { contact_id: "o", contact_name: "Evolution Medical", contact_type: "customer" },
    ]);
    expect(await run(complete)).toMatch(/^Created client/);
  });

  it("asks before creating a client that only looks similar, and creates it once confirmed", async () => {
    zoho.listZohoCustomers.mockResolvedValue([
      {
        contact_id: "old4",
        contact_name: "Sunrise Dental Clinic Mumbai",
        contact_type: "customer",
      },
    ]);
    expect(await run(complete)).toMatch(/similar clients: "Sunrise Dental Clinic Mumbai"/);
    expect(zoho.createZohoCustomer).not.toHaveBeenCalled();

    await run({ ...complete, createEvenIfSimilar: true });
    expect(zoho.createZohoCustomer).toHaveBeenCalledOnce();
  });
});
