import { eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The daily summary and Review now against a real Postgres: who is due, the
 * once-a-day claim, and what each number is asked about. WhatsApp is mocked.
 * Skipped without DATABASE_URL.
 *
 * Numbers are from +44 7700 900400–499, a range reserved for fiction.
 */

const sendTextMessage = vi.hoisted(() => vi.fn());
const sendApprovalButtons = vi.hoisted(() => vi.fn());
const sendTemplateMessage = vi.hoisted(() => vi.fn());
vi.mock("@/lib/whatsapp/client", () => ({
  sendTextMessage,
  sendApprovalButtons,
  sendTemplateMessage,
}));

import { db } from "@/lib/db/client";
import {
  approvalQueue,
  organizations,
  whatsappInboundMessages,
  whatsappLinks,
} from "@/lib/db/schema";
import { runDailySummaries } from "./daily";
import { reviewAction, startReview } from "./review";

const PREFIX = "test_dailysum_";
const ORG = `${PREFIX}org`;
const OWNER = "447700900401"; // full access, summary at 7 pm, chatting today
const LATER = "447700900402"; // full access, summary at 8 pm
const STAFF = "447700900403"; // expenses only
// 21 Dec 2026, 7:00 pm in India.
const NOW = new Date("2026-12-21T13:30:00Z");

const billPayload = (notifiedNumbers: string[], vendorName: string, total: number) => ({
  inboundEmailId: `${PREFIX}email`,
  source: "forward",
  forwardedBy: "owner@example.com",
  vendorEmail: null,
  notifiedNumbers,
  fileName: null,
  warnings: [],
  interState: false,
  invoice: {
    isInvoice: true,
    vendorName,
    vendorGstin: null,
    vendorEmail: null,
    buyerName: null,
    buyerGstin: null,
    invoiceNumber: "SS-1042",
    invoiceDate: "2026-12-18",
    dueDate: null,
    currency: "INR",
    lines: [],
    subtotal: total,
    cgst: 0,
    sgst: 0,
    igst: 0,
    cess: 0,
    roundOff: 0,
    total,
    expenseAccount: null,
  },
});

async function cleanup() {
  await db.delete(whatsappLinks).where(like(whatsappLinks.phone, "+4477009004%"));
  await db.delete(organizations).where(inArray(organizations.id, [ORG])); // cascades
  await db
    .delete(whatsappInboundMessages)
    .where(like(whatsappInboundMessages.id, `wamid.${PREFIX}%`));
}

describe.skipIf(!process.env.DATABASE_URL)("daily summary with real data", () => {
  beforeAll(async () => {
    await cleanup();
    await db.insert(organizations).values({ id: ORG, name: "Kumar Traders" });
    await db.insert(whatsappLinks).values([
      { phone: `+${OWNER}`, orgId: ORG, canInvoice: true, summaryTime: "19:00", linkedBy: "test" },
      { phone: `+${LATER}`, orgId: ORG, canInvoice: true, summaryTime: "20:00", linkedBy: "test" },
      { phone: `+${STAFF}`, orgId: ORG, canInvoice: false, linkedBy: "test" },
    ]);
    // The owner wrote to FinAI an hour ago, so a normal message can go.
    await db.insert(whatsappInboundMessages).values({
      id: `wamid.${PREFIX}1`,
      fromNumber: OWNER,
      receivedAt: new Date(NOW.getTime() - 60 * 60 * 1000),
    });
    await db.insert(approvalQueue).values([
      {
        id: `${PREFIX}inv`,
        orgId: ORG,
        type: "invoice_send",
        payload: {
          zohoConnectionId: "c1",
          zohoInvoiceId: "z1",
          invoiceNumber: "INV-000123",
          customerName: "Mehta Exports",
          total: 45000,
          whatsappTo: OWNER,
        },
        createdAt: new Date("2026-12-21T05:00:00Z"),
      },
      {
        id: `${PREFIX}bill`,
        orgId: ORG,
        type: "bill_record",
        sourceChannel: "email",
        payload: billPayload([`+${OWNER}`], "Sharma Stationers", 12400),
        createdAt: new Date("2026-12-21T06:00:00Z"),
      },
      {
        id: `${PREFIX}exp`,
        orgId: ORG,
        type: "expense_record",
        sourceChannel: "whatsapp",
        payload: {
          vendorName: "Uber",
          categoryDescription: "Travel",
          amount: 25000,
          cgst: 0,
          sgst: 0,
          igst: 0,
          totalAmount: 25000,
        },
        createdAt: new Date("2026-12-21T07:00:00Z"),
      },
      {
        id: `${PREFIX}done`,
        orgId: ORG,
        type: "bill_record",
        status: "approved",
        payload: billPayload([`+${OWNER}`], "Old Supplier", 999),
      },
    ]);
  });
  beforeEach(() => {
    vi.clearAllMocks();
    sendTextMessage.mockResolvedValue({});
    sendApprovalButtons.mockResolvedValue({});
  });
  afterAll(cleanup);

  it("sends a due number its summary once, and nobody else", async () => {
    // Other test companies in the database may be due too; look at this one.
    const ours = (r: { orgId: string }[]) => r.filter((x) => x.orgId === ORG);
    const sentTo = (phone: string) =>
      sendApprovalButtons.mock.calls.filter(([m]) => m.to === phone).map(([m]) => m);
    expect(ours(await runDailySummaries(NOW))).toEqual([
      { phone: "•••• 0401", orgId: ORG, outcome: "buttons" },
    ]);
    const [msg] = sentTo(`+${OWNER}`);
    expect(msg.body).toContain("1. Approve invoice for Mehta Exports, ₹45,000");
    expect(msg.body).toContain("2. Approve 2 bills, ₹37,400");
    expect(msg.body).toContain("In ₹0 · Out ₹0");

    const [link] = await db
      .select({ sentOn: whatsappLinks.summarySentOn })
      .from(whatsappLinks)
      .where(eq(whatsappLinks.phone, `+${OWNER}`));
    expect(link.sentOn).toBe("2026-12-21");

    // Run again the same evening: nothing more goes out.
    expect(ours(await runDailySummaries(NOW))).toEqual([]);
    expect(sentTo(`+${OWNER}`)).toHaveLength(1);
    expect(sentTo(`+${LATER}`)).toHaveLength(0);
  });

  it("goes through the items one at a time, invoices first", async () => {
    await startReview(ORG, OWNER);
    expect(sendApprovalButtons.mock.calls[0][0].body).toContain("1 of 3 · Invoice draft");

    await reviewAction({ orgId: ORG, from: OWNER, action: "skip", approvalId: `${PREFIX}inv` });
    expect(sendApprovalButtons.mock.calls[1][0].body).toContain("2 of 3 · Bill");

    await reviewAction({ orgId: ORG, from: OWNER, action: "reject", approvalId: `${PREFIX}exp` });
    const [exp] = await db
      .select({ status: approvalQueue.status })
      .from(approvalQueue)
      .where(eq(approvalQueue.id, `${PREFIX}exp`));
    expect(exp.status).toBe("rejected");
    expect(sendTextMessage.mock.calls[0][0].text).toBe(
      "❌ Discarded the ₹25,000 expense from Uber. Nothing was recorded.",
    );
    expect(sendTextMessage.mock.calls[1][0].text).toBe("That's everything waiting for your yes.");
  });

  it("doesn't show a number what was put to someone else", async () => {
    await startReview(ORG, LATER);
    // Only the expense, which isn't tied to a number, and it's been rejected.
    expect(sendApprovalButtons).not.toHaveBeenCalled();
    expect(sendTextMessage.mock.calls[0][0].text).toBe(
      "Nothing is waiting for your yes right now.",
    );
  });
});
