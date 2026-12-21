import { and, eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The WhatsApp handler routing real messages by the sender's number, against a
 * real Postgres. WhatsApp and Claude are mocked; everything FinAI stores is
 * real. Skipped without DATABASE_URL.
 *
 * Numbers are from +44 7700 900100–199, a range reserved for fiction (see
 * sender-links.int.test.ts for how the ranges are shared out).
 */

const sendTextMessage = vi.hoisted(() => vi.fn());
const runWhatsAppAgent = vi.hoisted(() => vi.fn());

vi.mock("./client", () => ({ sendTextMessage, downloadMedia: vi.fn() }));
vi.mock("./transcribe", () => ({ transcribeAudio: vi.fn() }));
vi.mock("./agent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./agent")>()),
  runWhatsAppAgent,
}));

import { db } from "@/lib/db/client";
import {
  aiConversations,
  approvalQueue,
  organizations,
  whatsappInboundMessages,
  whatsappLinks,
} from "@/lib/db/schema";
import { handleWhatsAppMessage, type WhatsAppInbound } from "./handle-message";
import { createJoinCode } from "./sender-links";

const PREFIX = "test_wahandle_";
const ORG_A = `${PREFIX}org_a`;
const ORG_B = `${PREFIX}org_b`;
const ALICE = "447700900101"; // will join Acme
const BOB = "447700900102"; // linked to Beta, can invoice
const STRANGER = "447700900103";

let seq = 0;
/** A text message, claimed in whatsapp_inbound_messages as the webhook does. */
async function text(from: string, body: string): Promise<WhatsAppInbound> {
  const id = `wamid.${PREFIX}${++seq}`;
  await db.insert(whatsappInboundMessages).values({ id, fromNumber: from });
  return { id, from, type: "text", text: { body } };
}
const lastReply = () => sendTextMessage.mock.calls.at(-1)?.[0];

async function cleanup() {
  await db.delete(whatsappLinks).where(like(whatsappLinks.phone, "+4477009001%"));
  await db.delete(organizations).where(inArray(organizations.id, [ORG_A, ORG_B])); // cascades
  await db
    .delete(whatsappInboundMessages)
    .where(like(whatsappInboundMessages.id, `wamid.${PREFIX}%`));
}

describe.skipIf(!process.env.DATABASE_URL)("handleWhatsAppMessage with real links", () => {
  beforeAll(async () => {
    await cleanup();
    await db.insert(organizations).values([
      { id: ORG_A, name: "Acme Traders" },
      { id: ORG_B, name: "Beta Foods" },
    ]);
    await db
      .insert(whatsappLinks)
      .values({ phone: `+${BOB}`, orgId: ORG_B, canInvoice: true, linkedBy: "test" });
  });
  beforeEach(() => {
    vi.clearAllMocks();
    sendTextMessage.mockResolvedValue({});
    runWhatsAppAgent.mockResolvedValue("Here you go.");
  });
  afterAll(cleanup);

  it("answers an unknown number once, and never reaches the agent or stores a chat", async () => {
    await handleWhatsAppMessage(await text(STRANGER, "Show me the outstanding invoices"));
    expect(sendTextMessage).toHaveBeenCalledTimes(1);
    expect(lastReply()).toMatchObject({
      to: STRANGER,
      text: expect.stringMatching(/isn't linked/),
    });

    await handleWhatsAppMessage(await text(STRANGER, "Hello??"));
    expect(sendTextMessage).toHaveBeenCalledTimes(1);

    expect(runWhatsAppAgent).not.toHaveBeenCalled();
    const chats = await db
      .select()
      .from(aiConversations)
      .where(eq(aiConversations.contactHandle, STRANGER));
    expect(chats).toEqual([]);
  });

  it("links a number on JOIN, then routes its messages to that company", async () => {
    const { code } = await createJoinCode({ orgId: ORG_A, createdBy: null, canInvoice: false });

    await handleWhatsAppMessage(await text(ALICE, `JOIN ${code}`));
    expect(lastReply()).toMatchObject({
      to: ALICE,
      text: expect.stringMatching(/You've joined \*Acme Traders\*/),
    });
    expect(runWhatsAppAgent).not.toHaveBeenCalled();

    await handleWhatsAppMessage(await text(ALICE, "Who owes us money?"));
    expect(runWhatsAppAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: ORG_A,
        orgName: "Acme Traders",
        canInvoice: false,
        text: "Who owes us money?",
      }),
    );
    expect(lastReply()).toEqual({ to: ALICE, text: "Here you go." });
    const [chat] = await db
      .select()
      .from(aiConversations)
      .where(eq(aiConversations.contactHandle, ALICE));
    expect(chat.orgId).toBe(ORG_A);
  });

  it("refuses a code that was used or has expired", async () => {
    const used = await createJoinCode({ orgId: ORG_A, createdBy: null, canInvoice: true });
    await handleWhatsAppMessage(await text("447700900104", `JOIN ${used.code}`));
    await handleWhatsAppMessage(await text(STRANGER, `JOIN ${used.code}`));
    expect(lastReply().text).toMatch(/already been used/);

    const expired = await createJoinCode({
      orgId: ORG_A,
      createdBy: null,
      canInvoice: true,
      now: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
    });
    await handleWhatsAppMessage(await text(STRANGER, `JOIN ${expired.code}`));
    expect(lastReply().text).toMatch(/expired/);

    expect(runWhatsAppAgent).not.toHaveBeenCalled();
    const [link] = await db
      .select()
      .from(whatsappLinks)
      .where(eq(whatsappLinks.phone, `+${STRANGER}`));
    expect(link).toBeUndefined();
  });

  it("keeps each company's chats and invoices apart", async () => {
    // A pending invoice in Acme's queue, addressed to Bob's number.
    const [acmeInvoice] = await db
      .insert(approvalQueue)
      .values({
        orgId: ORG_A,
        type: "invoice_send",
        sourceChannel: "whatsapp",
        payload: {
          zohoConnectionId: "conn_acme",
          zohoInvoiceId: "zi_1",
          invoiceNumber: "INV-ACME-1",
          whatsappTo: BOB,
        },
      })
      .returning();

    // Bob is in Beta: his YES can't approve Acme's invoice, so it goes to the
    // agent with Beta's books instead.
    await handleWhatsAppMessage(await text(BOB, "yes"));
    expect(runWhatsAppAgent).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: ORG_B, orgName: "Beta Foods", canInvoice: true }),
    );

    // Nor can a tap on a button carrying Acme's approval id.
    const tapId = `wamid.${PREFIX}${++seq}`;
    await db.insert(whatsappInboundMessages).values({ id: tapId, fromNumber: BOB });
    await handleWhatsAppMessage({
      id: tapId,
      from: BOB,
      type: "interactive",
      interactive: { button_reply: { id: `inv_approve:${acmeInvoice.id}` } },
    });
    expect(lastReply()).toEqual({ to: BOB, text: "That invoice request is no longer available." });

    const [still] = await db
      .select()
      .from(approvalQueue)
      .where(eq(approvalQueue.id, acmeInvoice.id));
    expect(still.status).toBe("pending");

    const bobChats = await db
      .select({ orgId: aiConversations.orgId })
      .from(aiConversations)
      .where(and(eq(aiConversations.contactHandle, BOB)));
    expect(bobChats).toEqual([{ orgId: ORG_B }]);
  });
});
