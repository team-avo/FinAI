import { beforeEach, describe, expect, it, vi } from "vitest";
import { approvalQueue, inboundBillEmails, organizations } from "@/lib/db/schema";
import type { PurchaseInvoice } from "./invoice";

/**
 * processBillEmail, the step shared by forwarded emails and Gmail finds, with
 * the database, Claude, WhatsApp and Zoho stood in for.
 */

const dbMock = vi.hoisted(() => {
  type Query = { op: string; table?: unknown; set?: unknown };
  const m = {
    updates: [] as { table: unknown; set: Record<string, unknown> }[],
    resolve: (_q: Query): unknown => [],
  };
  const chain = (q: Query) => {
    const c: Record<string, unknown> = {};
    for (const k of ["where", "limit", "orderBy", "returning", "values", "onConflictDoNothing"]) {
      c[k] = () => c;
    }
    c.from = (table: unknown) => {
      q.table = table;
      return c;
    };
    c.set = (v: Record<string, unknown>) => {
      q.set = v;
      m.updates.push({ table: q.table, set: v });
      return c;
    };
    // biome-ignore lint/suspicious/noThenProperty: a thenable stands in for Drizzle's query builder
    c.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
      Promise.resolve(m.resolve(q)).then(res, rej);
    return c;
  };
  return {
    m,
    db: {
      select: () => chain({ op: "select" }),
      update: (table: unknown) => chain({ op: "update", table }),
      insert: (table: unknown) => chain({ op: "insert", table }),
    },
  };
});
const notify = vi.hoisted(() => ({
  billRecipients: vi.fn(),
  sendBillNote: vi.fn(),
  sendBillAlert: vi.fn(),
}));
const readPurchaseInvoice = vi.hoisted(() => vi.fn());
const enqueueApproval = vi.hoisted(() => vi.fn());
const logActivity = vi.hoisted(() => vi.fn());
const autoRecordBill = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/client", () => ({ db: dbMock.db }));
vi.mock("./notify", () => notify);
vi.mock("./read-invoice", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./read-invoice")>()),
  readPurchaseInvoice,
}));
vi.mock("@/lib/approvals/enqueue", () => ({ enqueueApproval }));
vi.mock("@/lib/trpc/routers/activity", () => ({ logActivity }));
vi.mock("@/lib/zoho/auth", () => ({ findConnectionForUserOrg: async () => null }));
vi.mock("@/lib/zoho/bills", () => ({ listZohoAccounts: vi.fn() }));
vi.mock("@/lib/email/inbound", () => ({}));
vi.mock("./decide", () => ({
  autoRecordBill,
  recordedText: (r: { billNumber: string }) => `✅ Added bill ${r.billNumber}.`,
}));

const { processBillEmail } = await import("./inbound");

const OURS = "27AABCA1234B1ZH";
const invoice: PurchaseInvoice = {
  isInvoice: true,
  vendorName: "Acme Supplies",
  vendorGstin: "27AAPFU0939F1ZV",
  vendorEmail: null,
  buyerName: null,
  buyerGstin: null,
  invoiceNumber: "INV-221",
  invoiceDate: "2026-12-14",
  dueDate: null,
  currency: "INR",
  lines: [{ description: "Paper", taxableAmount: 10000, gstRate: 18 }],
  subtotal: 10000,
  cgst: 900,
  sgst: 900,
  igst: 0,
  cess: 0,
  roundOff: 0,
  total: 11800,
  expenseAccount: null,
};
const notAnInvoice = { ...invoice, isInvoice: false };

const pdf = Buffer.from("%PDF-1.7 invoice");
const email = (source: "forward" | "gmail") => ({
  id: source === "gmail" ? "gmail:c1:m1" : "resend-1",
  orgId: "org1",
  source,
  forwardedBy: "owner@gmail.com",
  forwarderUserId: "u1",
  subject: "Tax invoice INV-221",
  text: "Please find the invoice attached.",
  vendor: { name: "Acme Supplies", email: "billing@acme.in" },
  attachments: [
    {
      filename: "INV-221.pdf",
      contentType: "application/pdf",
      size: pdf.length,
      disposition: "attachment",
      load: vi.fn(async () => pdf),
    },
  ],
});

let duplicates: unknown[] = [];
let approvalLimit: number | null = null;
const statuses = () =>
  dbMock.m.updates.filter((u) => u.table === inboundBillEmails).map((u) => u.set.status);

beforeEach(() => {
  vi.clearAllMocks();
  dbMock.m.updates = [];
  duplicates = [];
  approvalLimit = null;
  dbMock.m.resolve = (q) => {
    if (q.op === "select" && q.table === organizations)
      return [{ gstin: OURS, stateCode: "27", state: null, limit: approvalLimit }];
    if (q.op === "select" && q.table === approvalQueue) return duplicates;
    return [];
  };
  notify.billRecipients.mockResolvedValue(["+447700900301"]);
  notify.sendBillNote.mockResolvedValue(true);
  notify.sendBillAlert.mockResolvedValue("wamid.1");
  enqueueApproval.mockResolvedValue({ id: "ap1" });
  logActivity.mockResolvedValue(undefined);
});

describe("processBillEmail", () => {
  it("drops a Gmail email that isn't an invoice without a message", async () => {
    readPurchaseInvoice.mockResolvedValue(notAnInvoice);
    await processBillEmail(email("gmail"));
    expect(statuses()).toEqual(["no_invoice"]);
    expect(notify.sendBillNote).not.toHaveBeenCalled();
    expect(enqueueApproval).not.toHaveBeenCalled();
  });

  it("still tells the forwarder when a forwarded email has no invoice", async () => {
    readPurchaseInvoice.mockResolvedValue(notAnInvoice);
    await processBillEmail(email("forward"));
    expect(notify.sendBillNote).toHaveBeenCalledWith(
      "+447700900301",
      expect.stringContaining("couldn't find an invoice"),
    );
  });

  it("asks on WhatsApp about an invoice found in Gmail, saying where it was found", async () => {
    readPurchaseInvoice.mockResolvedValue(invoice);
    const e = email("gmail");
    await processBillEmail(e);
    expect(e.attachments[0].load).toHaveBeenCalledOnce();
    expect(readPurchaseInvoice.mock.calls[0][0].file).toEqual({
      data: pdf,
      type: "application/pdf",
    });
    expect(enqueueApproval.mock.calls[0][0]).toMatchObject({
      type: "bill_record",
      payload: { inboundEmailId: "gmail:c1:m1", source: "gmail", forwardedBy: "owner@gmail.com" },
    });
    expect(notify.sendBillAlert).toHaveBeenCalledOnce();
    expect(statuses()).toEqual(["alerted"]);
    expect(logActivity.mock.calls[0][0]).toMatchObject({ actor: "gmail", action: "bill:received" });
  });

  it("skips the company's own sales invoice found in Gmail", async () => {
    readPurchaseInvoice.mockResolvedValue({ ...invoice, vendorGstin: OURS });
    await processBillEmail(email("gmail"));
    expect(statuses()).toEqual(["own_invoice"]);
    expect(enqueueApproval).not.toHaveBeenCalled();
    expect(notify.sendBillNote).not.toHaveBeenCalled();
  });

  it("skips a Gmail copy of an invoice it already has, without a message", async () => {
    readPurchaseInvoice.mockResolvedValue(invoice);
    duplicates = [{ id: "ap0", payload: { invoice } }];
    await processBillEmail(email("gmail"));
    expect(statuses()).toEqual(["duplicate"]);
    expect(notify.sendBillNote).not.toHaveBeenCalled();
  });

  it("says where it was found when FinAI can't add a Gmail invoice by itself", async () => {
    readPurchaseInvoice.mockResolvedValue({ ...invoice, currency: "USD" });
    await processBillEmail(email("gmail"));
    expect(statuses()).toEqual(["needs_manual"]);
    expect(notify.sendBillNote.mock.calls[0][1]).toContain("found in owner@gmail.com's Gmail");
  });

  it("adds a bill under the company's limit without asking, and says so", async () => {
    readPurchaseInvoice.mockResolvedValue(invoice);
    approvalLimit = 15000;
    autoRecordBill.mockResolvedValue({ billNumber: "INV-221" });
    await processBillEmail(email("forward"));
    expect(autoRecordBill).toHaveBeenCalledWith({ id: "ap1" }, 15000);
    expect(notify.sendBillAlert).not.toHaveBeenCalled();
    expect(notify.sendBillNote.mock.calls[0][1]).toContain("under your ₹15,000 approval limit");
    expect(logActivity.mock.calls[0][0].output).toMatchObject({ autoApproved: true });
  });

  it("asks as usual when a bill is at or over the limit", async () => {
    readPurchaseInvoice.mockResolvedValue(invoice);
    approvalLimit = 11800;
    await processBillEmail(email("forward"));
    expect(autoRecordBill).not.toHaveBeenCalled();
    expect(notify.sendBillAlert).toHaveBeenCalledOnce();
  });

  it("asks about every bill when the limit is 0", async () => {
    readPurchaseInvoice.mockResolvedValue({ ...invoice, total: 50 });
    approvalLimit = 0;
    await processBillEmail(email("forward"));
    expect(autoRecordBill).not.toHaveBeenCalled();
    expect(notify.sendBillAlert).toHaveBeenCalledOnce();
  });

  it("asks about a bill under the limit when something on it looks off", async () => {
    readPurchaseInvoice.mockResolvedValue({ ...invoice, invoiceNumber: null });
    approvalLimit = 50000;
    await processBillEmail(email("forward"));
    expect(autoRecordBill).not.toHaveBeenCalled();
    expect(notify.sendBillAlert).toHaveBeenCalledOnce();
  });

  it("falls back to asking when a bill under the limit can't be added", async () => {
    readPurchaseInvoice.mockResolvedValue(invoice);
    approvalLimit = 50000;
    autoRecordBill.mockResolvedValue(null);
    await processBillEmail(email("forward"));
    expect(autoRecordBill).toHaveBeenCalledOnce();
    expect(notify.sendBillAlert).toHaveBeenCalledOnce();
  });
});
