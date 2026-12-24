import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Where a company keeps its books, against a real Postgres: a company on
 * TallyPrime never uses Zoho even when connected, its approved bills go into
 * FinAI's books, and its entries come out as TallyPrime import files.
 * Skipped without DATABASE_URL.
 */

vi.mock("@/lib/trpc/routers/activity", () => ({ logActivity: async () => {} }));

import {
  createJournalEntry,
  getAccountByCode,
  postExpense,
  postInvoice,
  postPaymentReceipt,
} from "@/lib/accounting/journal";
import { recordApprovedBill } from "@/lib/bills/record";
import { recordedText } from "@/lib/bills/decide";
import type { BillPayload } from "@/lib/bills/payload";
import { db } from "@/lib/db/client";
import {
  approvalQueue,
  contacts,
  invoices,
  journalEntries,
  organizations,
  payments,
  users,
  zohoConnections,
} from "@/lib/db/schema";
import { ensureOrgSeeded } from "@/lib/db/seed";
import { ledgerForDraft } from "@/lib/journals/ledger";
import { createCallerFactory } from "@/lib/trpc/init";
import { settingsRouter } from "@/lib/trpc/routers/settings";
import { effectiveBooks, notInZohoBooks, zohoBooks } from "./index";
import { wellFormed } from "./well-formed";
import { loadTallyExport, tallyExportFiles } from "./tally-export";

const orgId = "test_tally_books_org";
const userId = "test_tally_books_user";
const ist = (ymd: string) => new Date(`${ymd}T10:00:00+05:30`);

const billPayload: BillPayload = {
  inboundEmailId: "test_tally_inbound_1",
  source: "forward",
  forwardedBy: "accounts@advertout.test",
  vendorEmail: "billing@khanna.test",
  notifiedNumbers: [],
  fileName: null,
  invoice: {
    isInvoice: true,
    vendorName: "Khanna Hardware (test)",
    vendorGstin: "27AAPFU0939F1ZV",
    vendorEmail: null,
    buyerName: null,
    buyerGstin: null,
    invoiceNumber: "KH/221",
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
    expenseAccount: "Stationery & Printing",
  },
  warnings: [],
  interState: false,
};

describe.skipIf(!process.env.DATABASE_URL)("TallyPrime books", () => {
  const owner = createCallerFactory(settingsRouter)({ orgId, userId, role: "owner" });
  const viewer = createCallerFactory(settingsRouter)({ orgId, userId, role: "viewer" });
  const cleanup = async () => {
    await db.delete(journalEntries).where(eq(journalEntries.orgId, orgId));
    await db.delete(organizations).where(eq(organizations.id, orgId)); // cascades the rest
    await db.delete(users).where(eq(users.id, userId));
  };
  const setBooks = (system: "zoho" | "tally" | "finai" | null) =>
    db.update(organizations).set({ booksSystem: system }).where(eq(organizations.id, orgId));

  beforeAll(async () => {
    await cleanup();
    await db.insert(users).values({ id: userId, name: "T", email: `${userId}@t.test` });
    await ensureOrgSeeded(orgId);
    await db.insert(zohoConnections).values({
      userId,
      orgId,
      zohoOrgId: "999",
      accessToken: "test-not-a-token",
      refreshToken: "test-not-a-token",
      accessTokenExpiresAt: new Date(Date.now() + 3600_000),
    });
  });
  afterAll(cleanup);
  beforeEach(async () => {
    await setBooks(null);
    await db.delete(journalEntries).where(eq(journalEntries.orgId, orgId));
    await db.delete(approvalQueue).where(eq(approvalQueue.orgId, orgId));
  });

  it("uses Zoho only when the company keeps its books there", async () => {
    expect(await zohoBooks(null, orgId)).toMatchObject({ zohoOrgId: "999" });
    expect(await effectiveBooks(orgId)).toEqual({ system: "zoho", chosen: null, zohoConnected: true });

    await setBooks("tally");
    expect(await zohoBooks(userId, orgId)).toBeNull();
    expect(await effectiveBooks(orgId)).toMatchObject({ system: "tally", zohoConnected: true });
    expect(await notInZohoBooks(orgId)).toContain("keeps its books in TallyPrime");
    await expect(
      ledgerForDraft(orgId, { ledger: "zoho", zohoConnectionId: "anything" }),
    ).rejects.toThrow("now keeps its books in TallyPrime");

    await setBooks("finai");
    expect(await zohoBooks(null, orgId)).toBeNull();
    await setBooks("zoho");
    expect(await zohoBooks(null, orgId)).toMatchObject({ zohoOrgId: "999" });
  });

  it("lets owners and accountants change it, not reviewers", async () => {
    expect(await owner.setBooks({ system: "tally" })).toMatchObject({ system: "tally", chosen: "tally" });
    expect(await owner.books()).toMatchObject({ system: "tally", canEdit: true });
    await expect(viewer.setBooks({ system: "zoho" })).rejects.toThrow();
    expect((await owner.books()).system).toBe("tally");
  });

  it("books an approved bill in FinAI's books, once", async () => {
    await setBooks("tally");
    const [row] = await db
      .insert(approvalQueue)
      .values({ orgId, type: "bill_record", status: "approved", payload: billPayload, sourceChannel: "email" })
      .returning();
    const r = await recordApprovedBill(row);
    expect(r).toMatchObject({
      billNumber: "KH/221",
      vendorName: "Khanna Hardware (test)",
      total: 11800,
      accountName: "Stationery & Printing",
      books: "tally",
      alreadyExisted: false,
    });
    expect(recordedText(r)).toBe(
      "✅ Added bill KH/221 from Khanna Hardware (test) for ₹11,800.00 to pency.ai's books, under Stationery & Printing. It will be in your next TallyPrime import file.",
    );
    expect((await recordApprovedBill(row)).alreadyExisted).toBe(true);
    const entries = await db
      .select()
      .from(journalEntries)
      .where(and(eq(journalEntries.orgId, orgId), eq(journalEntries.sourceType, "bill")));
    expect(entries).toHaveLength(1);
  });

  it("exports every kind of entry as TallyPrime ledgers and vouchers", async () => {
    await setBooks("tally");
    const [acme] = await db
      .insert(contacts)
      .values({ orgId, type: "customer", name: "Acme Ltd (test)", gstin: "27AAACA1234A1Z5", billingState: "Maharashtra" })
      .returning();
    const [inv] = await db
      .insert(invoices)
      .values({ orgId, number: "INV-T1", contactId: acme.id, contactName: acme.name, issueDate: ist("2026-12-10"), total: "1180" })
      .returning();
    const income = await getAccountByCode(orgId, "4120");
    await postInvoice({
      orgId,
      invoiceId: inv.id,
      date: ist("2026-12-10"),
      subtotal: 1000,
      cgst: 90,
      sgst: 90,
      igst: 0,
      total: 1180,
      contactName: acme.name,
      incomeAccountId: income as string,
    });
    const [pay] = await db
      .insert(payments)
      .values({ orgId, contactId: acme.id, date: ist("2026-12-12"), amount: "1180", type: "received" })
      .returning();
    await postPaymentReceipt({ orgId, paymentId: pay.id, date: ist("2026-12-12"), amount: 1180, contactName: acme.name });
    await postExpense({
      orgId,
      expenseId: "exp_test_1",
      date: ist("2026-12-13"),
      amount: 450,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total: 450,
      expenseAccountId: (await getAccountByCode(orgId, "6540")) as string,
      description: "Team lunch",
      bankAccountId: (await getAccountByCode(orgId, "1110")) as string,
    });
    await createJournalEntry({
      orgId,
      date: ist("2026-12-15"),
      sourceType: "manual",
      narration: "Prepaid rent used",
      lines: [
        { accountId: (await getAccountByCode(orgId, "6210")) as string, debit: 175, credit: 0 },
        { accountId: (await getAccountByCode(orgId, "1600")) as string, debit: 0, credit: 175 },
      ],
    });
    const [billRow] = await db
      .insert(approvalQueue)
      .values({ orgId, type: "bill_record", status: "approved", payload: billPayload, sourceChannel: "email" })
      .returning();
    await recordApprovedBill(billRow);
    // Outside the dates: left out.
    await createJournalEntry({
      orgId,
      date: ist("2026-11-30"),
      sourceType: "manual",
      narration: "Last month",
      lines: [
        { accountId: (await getAccountByCode(orgId, "6210")) as string, debit: 10, credit: 0 },
        { accountId: (await getAccountByCode(orgId, "1600")) as string, debit: 0, credit: 10 },
      ],
    });

    const { ledgers, vouchers } = await loadTallyExport(orgId, "2026-12-01", "2026-12-31");
    expect(vouchers.map((v) => [v.date, v.type])).toEqual([
      ["2026-12-10", "Sales"],
      ["2026-12-12", "Receipt"],
      ["2026-12-13", "Payment"],
      ["2026-12-14", "Purchase"],
      ["2026-12-15", "Journal"],
    ]);

    const sale = vouchers[0];
    expect(sale).toMatchObject({ number: "INV-T1", party: "Acme Ltd (test)" });
    expect(sale.lines).toEqual([
      { ledger: "Acme Ltd (test)", debit: 1180, credit: 0, isParty: true },
      { ledger: "Digital Marketing Services", debit: 0, credit: 1000 },
      { ledger: "CGST Payable", debit: 0, credit: 90 },
      { ledger: "SGST Payable", debit: 0, credit: 90 },
    ]);
    expect(vouchers[1].lines.map((l) => l.ledger)).toEqual(["Bank Account", "Acme Ltd (test)"]);
    expect(vouchers[2].lines.map((l) => l.ledger)).toEqual(["Meals & Food", "Cash in Hand"]);
    expect(vouchers[3]).toMatchObject({ reference: "KH/221", party: "Khanna Hardware (test)" });
    expect(vouchers[3].lines.at(-1)).toEqual({ ledger: "Khanna Hardware (test)", debit: 0, credit: 11800, isParty: true });

    const byName = new Map(ledgers.map((l) => [l.name, l]));
    expect(byName.get("Acme Ltd (test)")).toEqual({
      name: "Acme Ltd (test)",
      parent: "Sundry Debtors",
      gstin: "27AAACA1234A1Z5",
      state: "Maharashtra",
    });
    expect(byName.get("Khanna Hardware (test)")).toMatchObject({ parent: "Sundry Creditors", gstin: "27AAPFU0939F1ZV" });
    expect(byName.get("CGST Payable")).toMatchObject({ parent: "Duties & Taxes", gstDutyHead: "Central Tax" });
    expect(byName.get("CGST Input Credit")).toMatchObject({ parent: "Duties & Taxes", gstDutyHead: "Central Tax" });
    expect(byName.get("Bank Account")).toMatchObject({ parent: "Bank Accounts" });
    expect(byName.get("Cash in Hand")).toMatchObject({ parent: "Cash-in-Hand" });
    expect(byName.get("Prepaid Expenses")).toMatchObject({ parent: "Current Assets" });
    // Receivables and payables went to the customer's and vendor's own ledgers.
    expect(byName.has("Accounts Receivable")).toBe(false);
    expect(byName.has("Accounts Payable")).toBe(false);

    const files = await tallyExportFiles(orgId, "2026-12-01", "2026-12-31");
    expect(files).toMatchObject({ voucherCount: 5, ledgerCount: ledgers.length });
    expect(wellFormed(files.ledgersXml)).toBe(true);
    expect(wellFormed(files.vouchersXml)).toBe(true);
    expect(files.vouchersXml).not.toContain("Last month");

    expect(await owner.tallyExportSummary({ from: "2026-12-01", to: "2026-12-31" })).toEqual({
      ledgers: ledgers.length,
      vouchers: 5,
      byType: { Sales: 1, Receipt: 1, Payment: 1, Purchase: 1, Journal: 1 },
    });
  });
});
