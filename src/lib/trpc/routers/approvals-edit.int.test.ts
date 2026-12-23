import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Editing a held journal entry or forwarded vendor invoice on the Approvals
 * page, then approving it, against a real Postgres. Journals post to FinAI's
 * own ledger (no Zoho connected). Skipped without DATABASE_URL.
 */

vi.mock("@/lib/zoho/auth", () => ({
  findConnectionForUserOrg: async () => null,
  getFreshConnection: async () => {
    throw new Error("Zoho isn't used in this test.");
  },
}));
vi.mock("@/lib/trpc/routers/activity", () => ({ logActivity: async () => {} }));

import type { BillPayload } from "@/lib/bills/payload";
import { db } from "@/lib/db/client";
import { approvalQueue, journalEntries, organizations, users } from "@/lib/db/schema";
import { ensureOrgSeeded } from "@/lib/db/seed";
import { draftJournal, type JournalPayload } from "@/lib/journals/drafts";
import { createCallerFactory } from "../init";
import { approvalsRouter } from "./approvals";

const orgId = "test_approvals_edit_org";
const userId = "test_approvals_edit_user";
const billId = "test_approvals_edit_bill";

const swiggy = {
  date: "2026-12-17",
  narration: "Swiggy wallet top-up of Rs 5,000; Rs 175 used for an order",
  lines: [
    { account: "Swiggy Wallet", debit: 5000 },
    { account: "Bank Account", credit: 5000 },
    { account: "Meals & Food", debit: 175 },
    { account: "Swiggy Wallet", credit: 175 },
  ],
  newAccounts: [{ name: "Swiggy Wallet", kind: "prepaid" as const }],
};

const billPayload: BillPayload = {
  inboundEmailId: "test_inbound_1",
  source: "forward",
  forwardedBy: "accounts@advertout.test",
  vendorEmail: "billing@acme.test",
  notifiedNumbers: [],
  fileName: null,
  invoice: {
    isInvoice: true,
    vendorName: "Acme Supplies Pvt Ltd",
    vendorGstin: "27AAPFU0939F1ZV",
    vendorEmail: null,
    buyerName: null,
    buyerGstin: null,
    invoiceNumber: null,
    invoiceDate: "2026-12-14",
    dueDate: null,
    currency: "INR",
    lines: [{ description: "Printer paper", taxableAmount: 10000, gstRate: 18 }],
    subtotal: 10000,
    cgst: 900,
    sgst: 900,
    igst: 0,
    cess: 0,
    roundOff: 0,
    total: 11800,
    expenseAccount: "Office Supplies",
  },
  warnings: ["There's no invoice number on it."],
  interState: false,
};

describe.skipIf(!process.env.DATABASE_URL)("editing drafts on the Approvals page", () => {
  const caller = createCallerFactory(approvalsRouter)({ orgId, userId, role: "owner" });
  const viewer = createCallerFactory(approvalsRouter)({ orgId, userId, role: "viewer" });
  const cleanup = async () => {
    await db.delete(journalEntries).where(eq(journalEntries.orgId, orgId));
    await db.delete(organizations).where(eq(organizations.id, orgId)); // cascades the rest
    await db.delete(users).where(eq(users.id, userId));
  };
  const row = async (id: string) => {
    const [r] = await db.select().from(approvalQueue).where(eq(approvalQueue.id, id));
    return r;
  };
  const draft = async () => {
    const res = await draftJournal({ orgId, userId, whatsappTo: null }, swiggy);
    if (res.status !== "drafted") throw new Error(`not drafted: ${JSON.stringify(res)}`);
    return res.approvalId;
  };
  const edited = (over: Partial<typeof swiggy> = {}) => ({ ...swiggy, ...over });

  beforeAll(async () => {
    await cleanup();
    await db.insert(users).values({ id: userId, name: "T", email: `${userId}@t.test` });
    await ensureOrgSeeded(orgId);
    await db
      .update(organizations)
      .set({ gstin: "27AABCA1234B1ZH" })
      .where(eq(organizations.id, orgId));
  });
  afterAll(cleanup);
  beforeEach(async () => {
    await db.delete(approvalQueue).where(eq(approvalQueue.orgId, orgId));
  });

  it("saves an edited journal in place, and Approve posts the edited lines", async () => {
    const id = await draft();
    const saved = await caller.editJournal({
      id,
      entry: edited({
        narration: "Swiggy wallet top-up; one order",
        lines: [
          { account: "Swiggy Wallet", debit: 5000 },
          { account: "Bank Account", credit: 5000 },
          { account: "Meals & Food", debit: 250 },
          { account: "Swiggy Wallet", credit: 250 },
        ],
      }),
    });
    expect(saved).toEqual({ status: "saved", warnings: [] });

    const after = await row(id);
    const p = after.payload as JournalPayload;
    expect(after.status).toBe("pending");
    expect(p.narration).toBe("Swiggy wallet top-up; one order");
    expect(p.lines.map((l) => [l.accountName, l.debit, l.credit])).toEqual([
      ["Swiggy Wallet", 5000, 0],
      ["Bank Account", 0, 5000],
      ["Meals & Food", 250, 0],
      ["Swiggy Wallet", 0, 250],
    ]);
    expect(p.lines[0]).toMatchObject({ accountId: null, newKind: "prepaid" });
    expect(p.ledger).toBe("finai");
    expect(p.lastEditedAt).toBeTruthy();

    // An approver who still has the version before the edit on screen.
    await expect(caller.approve({ id, seenEditedAt: "" })).rejects.toThrow(
      "This journal entry was edited after you opened it, so it wasn't posted.",
    );
    expect((await row(id)).status).toBe("pending");

    const approved = await caller.approve({ id, seenEditedAt: p.lastEditedAt });
    expect(approved.status).toBe("approved");
    const posted = approved.posted as { balances: { account: string; balance: number }[] };
    expect(posted.balances).toContainEqual(
      expect.objectContaining({ account: "Swiggy Wallet", balance: 4750 }),
    );
  });

  it("checks the edited lines like a new draft and saves nothing when they're wrong", async () => {
    const id = await draft();
    const before = (await row(id)).payload;

    const unbalanced = await caller.editJournal({
      id,
      entry: edited({
        lines: [
          { account: "Swiggy Wallet", debit: 5000 },
          { account: "Bank Account", credit: 4000 },
        ],
      }),
    });
    expect(unbalanced.status).toBe("needs_fix");

    const unknown = await caller.editJournal({
      id,
      entry: edited({
        newAccounts: [],
        lines: [
          { account: "Zomato Wallet", debit: 100 },
          { account: "Bank Account", credit: 100 },
        ],
      }),
    });
    expect(unknown).toMatchObject({
      status: "unknown_accounts",
      accounts: [{ asked: "Zomato Wallet" }],
    });
    expect((await row(id)).payload).toEqual(before);
  });

  it("refuses an edit once the journal is handled, or from a read-only user", async () => {
    const id = await draft();
    await expect(viewer.editJournal({ id, entry: edited() })).rejects.toThrow("read-only");
    await caller.reject({ id });
    await expect(caller.editJournal({ id, entry: edited() })).rejects.toThrow(
      "This journal entry is no longer pending, so it can't be edited.",
    );
  });

  it("corrects a vendor invoice, works its GST out again and refreshes the warnings", async () => {
    await db.insert(approvalQueue).values({
      id: billId,
      orgId,
      type: "bill_record",
      sourceChannel: "email",
      payload: billPayload,
    });
    const res = await caller.editBill({
      id: billId,
      invoice: {
        vendorName: "Acme Supplies Private Limited",
        vendorGstin: "29ABCDE1234F1ZW", // Karnataka: IGST for a Maharashtra business
        invoiceNumber: "ACME/221",
        invoiceDate: "2026-12-14",
        dueDate: "2027-01-13",
        expenseAccount: "Printing and Stationery",
        lines: [{ description: "Printer paper", taxableAmount: 12000, gstRate: 18 }],
        roundOff: 0,
      },
    });
    expect(res.total).toBe(14160);

    const p = (await row(billId)).payload as BillPayload;
    expect(p.invoice).toMatchObject({
      vendorName: "Acme Supplies Private Limited",
      invoiceNumber: "ACME/221",
      dueDate: "2027-01-13",
      expenseAccount: "Printing and Stationery",
      subtotal: 12000,
      cgst: 0,
      sgst: 0,
      igst: 2160,
      total: 14160,
    });
    expect(p.interState).toBe(true);
    expect(p.warnings).not.toContain("There's no invoice number on it.");
    expect(p.inboundEmailId).toBe("test_inbound_1");
    expect(p.lastEditedAt).toBeTruthy();
  });

  it("lists drafts approved with edits under Approved", async () => {
    await db.insert(approvalQueue).values({
      id: billId,
      orgId,
      type: "bill_record",
      status: "edited",
      payload: billPayload,
    });
    const approved = await caller.list({ status: "approved" });
    expect(approved.map((r) => r.id)).toContain(billId);
  });
});
