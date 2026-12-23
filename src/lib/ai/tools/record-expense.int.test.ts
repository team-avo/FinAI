import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ZohoChartOfAccount } from "@/lib/zoho/types";

/**
 * A purchase sent to the bot, end to end against a real Postgres: with Zoho
 * Books connected it goes to Zoho as an expense (the Zoho API is mocked), after
 * asking which account paid; at or above the approval limit it waits on the
 * Approvals page and Approve adds it. Skipped without DATABASE_URL.
 */

const zoho = vi.hoisted(() => ({
  connected: true,
  created: [] as Record<string, unknown>[],
  activity: [] as { action: string }[],
}));

vi.mock("@/lib/zoho/auth", () => ({
  findConnectionForUserOrg: async () =>
    zoho.connected ? { id: "conn_test", orgId: "test_record_expense_org" } : null,
  getFreshConnection: async () => {
    throw new Error("not used");
  },
}));
vi.mock("@/lib/trpc/routers/activity", () => ({
  logActivity: async (e: { action: string }) => {
    zoho.activity.push(e);
  },
}));
vi.mock("@/lib/zoho/aggregator", () => ({ dropCachedAggregate: async () => {} }));
vi.mock("@/lib/zoho/bills", () => ({
  listZohoAccounts: async (): Promise<ZohoChartOfAccount[]> => [
    { account_id: "e1", account_name: "Repairs and Maintenance", account_type: "expense" },
    { account_id: "e2", account_name: "Other Expenses", account_type: "expense" },
    { account_id: "b1", account_name: "HDFC Bank Current", account_type: "bank" },
    { account_id: "c1", account_name: "Petty Cash", account_type: "cash" },
  ],
  searchZohoVendors: async () => [],
  createZohoVendor: async (_c: unknown, body: { contact_name: string }) => ({
    contact_id: "v_new",
    contact_name: body.contact_name,
  }),
}));
vi.mock("@/lib/zoho/expenses", () => ({
  createZohoExpense: async (_c: unknown, body: Record<string, unknown>) => {
    zoho.created.push(body);
    return { expense_id: `exp_${zoho.created.length}`, total: body.amount };
  },
}));

import { db } from "@/lib/db/client";
import { approvalQueue, expenses, journalEntries, organizations, users } from "@/lib/db/schema";
import { ensureOrgSeeded } from "@/lib/db/seed";
import { createCallerFactory } from "@/lib/trpc/init";
import { approvalsRouter } from "@/lib/trpc/routers/approvals";
import { buildRecordExpense } from "./index";

const orgId = "test_record_expense_org";
const userId = "test_record_expense_user";

const send = (input: Record<string, unknown>) =>
  // biome-ignore lint/suspicious/noExplicitAny: the AI SDK's execute signature
  (buildRecordExpense("whatsapp", orgId).execute as any)(input, {
    toolCallId: "t",
    messages: [],
  });

const hardware = {
  vendorName: "Khanna Hardware Shop",
  categoryDescription: "hardware repairs",
  amount: 450,
  cgst: 0,
  sgst: 0,
  igst: 0,
  date: "2026-12-23",
};

describe.skipIf(!process.env.DATABASE_URL)("purchases sent to the bot", () => {
  const caller = createCallerFactory(approvalsRouter)({ orgId, userId, role: "owner" });
  const queued = () => db.select().from(approvalQueue).where(eq(approvalQueue.orgId, orgId));
  const local = () => db.select().from(expenses).where(eq(expenses.orgId, orgId));
  const cleanup = async () => {
    await db.delete(journalEntries).where(eq(journalEntries.orgId, orgId));
    await db.delete(organizations).where(eq(organizations.id, orgId)); // cascades the rest
    await db.delete(users).where(eq(users.id, userId));
  };

  beforeAll(async () => {
    await cleanup();
    await db.insert(users).values({ id: userId, name: "T", email: `${userId}@t.test` });
    await ensureOrgSeeded(orgId);
    await db.update(organizations).set({ approvalLimit: 5000 }).where(eq(organizations.id, orgId));
  });
  afterAll(cleanup);
  beforeEach(async () => {
    await db.delete(approvalQueue).where(eq(approvalQueue.orgId, orgId));
    await db.delete(journalEntries).where(eq(journalEntries.orgId, orgId));
    await db.delete(expenses).where(eq(expenses.orgId, orgId));
    zoho.connected = true;
    zoho.created = [];
    zoho.activity = [];
  });

  it("asks which account paid before saving anything", async () => {
    const r = await send(hardware);
    expect(r).toMatchObject({
      status: "needs_paid_through",
      accounts: ["HDFC Bank Current", "Petty Cash"],
    });
    expect(r.message).toContain("Nothing is saved yet");
    expect(zoho.created).toEqual([]);
    expect(await queued()).toEqual([]);
    expect(await local()).toEqual([]);
  });

  it("adds a purchase under the limit to Zoho Books straight away", async () => {
    const r = await send({ ...hardware, paidThrough: "cash" });
    expect(r).toMatchObject({ status: "recorded", paidThrough: "Petty Cash", total: 450 });
    expect(zoho.created).toEqual([
      expect.objectContaining({
        account_id: "e1",
        paid_through_account_id: "c1",
        amount: 450,
        vendor_id: "v_new",
        description: "hardware repairs · added by FinAI from WhatsApp",
      }),
    ]);
    // Zoho is the one place it lives: not also in FinAI's own books.
    expect(await local()).toEqual([]);
    expect(zoho.activity.map((a) => a.action)).toContain("tool:recordExpense:zoho");
  });

  it("holds one at the limit on the Approvals page, and Approve adds it to Zoho", async () => {
    const r = await send({ ...hardware, amount: 6000, paidThrough: "HDFC" });
    expect(r).toContain("waiting on the Approvals page");
    expect(zoho.created).toEqual([]);
    const [row] = await queued();
    expect(row).toMatchObject({ type: "expense_record", status: "pending" });
    expect(row.payload).toMatchObject({
      paidThroughAccountId: "b1",
      paidThroughName: "HDFC Bank Current",
    });

    const listed = await caller.list({ status: "pending" });
    expect(listed.map((a) => a.id)).toEqual([row.id]);
    await caller.approve({ id: row.id });
    expect(zoho.created).toEqual([
      expect.objectContaining({ paid_through_account_id: "b1", amount: 6000 }),
    ]);
    expect((await queued())[0].status).toBe("approved");
  });

  it("won't approve a purchase queued before FinAI asked which account paid", async () => {
    const [row] = await db
      .insert(approvalQueue)
      .values({
        orgId,
        type: "expense_record",
        status: "pending",
        payload: { ...hardware, amount: 5000, totalAmount: 5000 },
        sourceChannel: "whatsapp",
      })
      .returning();
    await expect(caller.approve({ id: row.id })).rejects.toThrow(
      "FinAI doesn't know which account paid for this purchase",
    );
    expect(zoho.created).toEqual([]);
    expect((await queued())[0].status).toBe("pending");
  });

  it("keeps using FinAI's own books when Zoho isn't connected", async () => {
    zoho.connected = false;
    const r = await send(hardware);
    expect(r).toMatchObject({ vendorName: "Khanna Hardware Shop" });
    expect(zoho.created).toEqual([]);
    expect(await local()).toHaveLength(1);
  });
});
