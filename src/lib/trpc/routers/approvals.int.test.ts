import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { InvoiceSendPayload } from "@/lib/approvals/execute";

/**
 * Edit and approve racing on the same invoice, against a real Postgres (the row
 * lock is the thing under test) and an in-memory Zoho. Skipped without DATABASE_URL.
 */

const zoho = vi.hoisted(() => ({
  invoice: {} as Record<string, unknown>,
  emails: [] as { billedTo: unknown; total: unknown; to: unknown }[],
  /** Runs after Zoho has applied an edit but before its reply arrives. */
  afterPut: async () => {},
}));

vi.mock("@/lib/zoho/auth", () => ({ getFreshConnection: async () => ({ id: "c1" }) }));
vi.mock("@/lib/zoho/invoices", () => {
  const contacts = [
    { contact_id: "alpha", contact_name: "Alpha", email: "alpha@client.test" },
    { contact_id: "beta", contact_name: "Beta", email: "beta@client.test" },
  ];
  return {
    listZohoCustomers: async () => contacts,
    getZohoInvoice: async () => ({ ...zoho.invoice }),
    updateZohoDraftInvoice: async (
      _conn: unknown,
      _id: string,
      args: { customerId?: string; lines: { name: string; rate: number }[] },
    ) => {
      const customer = contacts.find((c) => c.contact_id === args.customerId);
      zoho.invoice = {
        ...zoho.invoice,
        ...(customer && {
          customer_id: customer.contact_id,
          customer_name: customer.contact_name,
        }),
        line_items: args.lines,
        total: args.lines[0].rate,
      };
      const reply = { ...zoho.invoice };
      await zoho.afterPut();
      return reply;
    },
    emailZohoInvoice: async (_conn: unknown, _id: string, args: { toMailIds: string[] }) => {
      zoho.emails.push({
        billedTo: zoho.invoice.customer_name,
        total: zoho.invoice.total,
        to: args.toMailIds,
      });
      zoho.invoice.status = "sent";
    },
    voidZohoInvoice: async () => {
      zoho.invoice.status = "void";
    },
  };
});

import { db } from "@/lib/db/client";
import { approvalQueue, organizations, users } from "@/lib/db/schema";
import { createCallerFactory } from "../init";
import { approvalsRouter } from "./approvals";

const orgId = "test_approvals_org";
const userId = "test_approvals_user";
const id = "test_approvals_item";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe.skipIf(!process.env.DATABASE_URL)("approving an invoice while it is edited", () => {
  const caller = createCallerFactory(approvalsRouter)({ orgId, userId, role: "owner" });
  const cleanup = async () => {
    await db.delete(organizations).where(eq(organizations.id, orgId)); // cascades approvals
    await db.delete(users).where(eq(users.id, userId));
  };
  const stored = async () => {
    const [row] = await db.select().from(approvalQueue).where(eq(approvalQueue.id, id));
    return { status: row.status, payload: row.payload as InvoiceSendPayload };
  };

  beforeAll(async () => {
    await cleanup();
    await db.insert(organizations).values({ id: orgId, name: "Approvals Test" });
    await db.insert(users).values({ id: userId, name: "T", email: `${userId}@t.test` });
  });
  afterAll(cleanup);

  beforeEach(async () => {
    zoho.emails = [];
    zoho.afterPut = async () => {};
    zoho.invoice = {
      invoice_id: "i1",
      customer_id: "alpha",
      customer_name: "Alpha",
      status: "draft",
      total: 25000,
      line_items: [{ name: "software services", rate: 25000, quantity: 1 }],
    };
    await db.delete(approvalQueue).where(eq(approvalQueue.id, id));
    await db.insert(approvalQueue).values({
      id,
      orgId,
      type: "invoice_send",
      payload: {
        zohoConnectionId: "c1",
        zohoInvoiceId: "i1",
        invoiceNumber: "INV-1",
        customerId: "alpha",
        customerName: "Alpha",
        customerEmail: "alpha@client.test",
        description: "software services",
        amount: 25000,
        total: 25000,
      },
    });
  });

  it("doesn't send a version the approver hasn't seen", async () => {
    zoho.afterPut = () => sleep(400);
    const edit = caller.editInvoice({ id, customerId: "beta", amount: 30000 });
    await sleep(150);
    await expect(caller.approve({ id, seenEditedAt: "" })).rejects.toThrow(
      /edited after you opened it/,
    );
    await edit;
    expect(zoho.emails).toEqual([]);
    expect(await stored()).toMatchObject({
      status: "pending",
      payload: { customerEmail: "beta@client.test", amount: 30000 },
    });
  });

  it("never mixes one client's invoice with another's address", async () => {
    // No seenEditedAt, as from WhatsApp: the approval waits for the edit, then
    // sends the new invoice to the new client.
    zoho.afterPut = () => sleep(400);
    const edit = caller.editInvoice({ id, customerId: "beta" });
    await sleep(150);
    await Promise.all([caller.approve({ id }), edit]);
    expect(zoho.emails).toEqual([{ billedTo: "Beta", total: 25000, to: ["beta@client.test"] }]);
  });

  it("recovers when Zoho applied an edit but its reply was lost", async () => {
    zoho.afterPut = async () => {
      throw new Error("socket hang up");
    };
    await expect(caller.editInvoice({ id, customerId: "beta" })).rejects.toThrow(/hang up/);
    expect((await stored()).payload.customerId).toBe("alpha");

    await expect(caller.approve({ id, seenEditedAt: "" })).rejects.toThrow(/no longer matches/);
    expect(zoho.emails).toEqual([]);

    const { status, payload } = await stored();
    expect(status).toBe("pending");
    await caller.approve({ id, seenEditedAt: payload.lastEditedAt });
    expect(zoho.emails).toEqual([{ billedTo: "Beta", total: 25000, to: ["beta@client.test"] }]);
  });

  it("emails once when two people approve together", async () => {
    await Promise.all([
      caller.approve({ id, seenEditedAt: "" }),
      caller.approve({ id, seenEditedAt: "" }),
    ]);
    expect(zoho.emails).toHaveLength(1);
  });

  it("refuses to edit an invoice already sent from Zoho", async () => {
    zoho.invoice.status = "sent";
    await expect(caller.editInvoice({ id, amount: 1 })).rejects.toThrow(/already sent from Zoho/);
    expect(zoho.invoice.total).toBe(25000);
  });
});
