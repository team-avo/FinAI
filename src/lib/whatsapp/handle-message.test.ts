import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendTextMessage = vi.hoisted(() => vi.fn());
const downloadMedia = vi.hoisted(() => vi.fn());
const runWhatsAppAgent = vi.hoisted(() => vi.fn());
const resolveInvoiceApprovalById = vi.hoisted(() => vi.fn());
const resolvePendingInvoiceByText = vi.hoisted(() => vi.fn());
const resolveSender = vi.hoisted(() => vi.fn());
const redeemJoinCode = vi.hoisted(() => vi.fn());
const hasWrittenInLastDay = vi.hoisted(() => vi.fn());
const resolvePendingJournalByText = vi.hoisted(() => vi.fn());
const stored = vi.hoisted(() => [] as unknown[]);
const history = vi.hoisted(() => ({ rows: [] as unknown[] }));
const readStatementFile = vi.hoisted(() => vi.fn());
const saveStatementUpload = vi.hoisted(() => vi.fn());

vi.mock("./client", () => ({ sendTextMessage, downloadMedia }));
vi.mock("./transcribe", () => ({ transcribeAudio: vi.fn() }));
vi.mock("@/lib/bank/statement-upload", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bank/statement-upload")>()),
  readStatementFile,
  saveStatementUpload,
}));
vi.mock("./agent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./agent")>()),
  runWhatsAppAgent,
}));
vi.mock("./invoice-approval", async () => ({
  ...(await import("./invoice-sender")),
  resolveInvoiceApprovalById,
  resolvePendingInvoiceByText,
}));
vi.mock("./sender-links", () => ({ resolveSender, redeemJoinCode, hasWrittenInLastDay }));
vi.mock("@/lib/journals/drafts", () => ({ resolvePendingJournalByText }));
vi.mock("@/lib/db/client", () => {
  const conversations = {
    from: () => conversations,
    where: () => conversations,
    limit: async () => [{ id: "conv1" }],
    orderBy: () => ({ limit: async () => history.rows }),
  };
  return {
    db: {
      select: () => conversations,
      insert: () => ({ values: async (v: unknown) => stored.push(v) }),
    },
  };
});

import { handleWhatsAppMessage } from "./handle-message";

const PARTNER = "919800000001";
const TEAMMATE = "919800000003";
const STRANGER = "919800000002";
/** Numbers linked in whatsapp_links: the partner can invoice, the teammate can't. */
const LINKED: Record<string, object> = {
  [PARTNER]: {
    orgId: "org_acme",
    orgName: "Acme Traders",
    userId: "user_partner",
    canInvoice: true,
  },
  [TEAMMATE]: { orgId: "org_acme", orgName: "Acme Traders", userId: null, canInvoice: false },
};
const text = (from: string, body: string) => ({
  id: "wamid.1",
  from,
  type: "text",
  text: { body },
});

beforeEach(() => {
  vi.clearAllMocks();
  stored.length = 0;
  history.rows = [];
  resolveSender.mockImplementation(async (from: string) =>
    LINKED[from] ? { phone: `+${from}`, ...LINKED[from] } : null,
  );
  hasWrittenInLastDay.mockResolvedValue(false);
  sendTextMessage.mockResolvedValue({});
  runWhatsAppAgent.mockResolvedValue("Drafted INV-000008.");
  resolvePendingInvoiceByText.mockResolvedValue(null);
  resolvePendingJournalByText.mockResolvedValue(null);
});
afterEach(() => vi.unstubAllEnvs());

describe("handleWhatsAppMessage", () => {
  it("lets a partner linked with invoicing use their company's books, and replies", async () => {
    history.rows = [
      { role: "assistant", content: "What's their GSTIN?" },
      { role: "user", content: "Add Acme Labs" },
    ];
    await handleWhatsAppMessage(text(PARTNER, "Invoice Acme ₹50,000 for website work"));

    expect(runWhatsAppAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org_acme",
        orgName: "Acme Traders",
        userId: "user_partner",
        text: "Invoice Acme ₹50,000 for website work",
        canInvoice: true,
        whatsappTo: PARTNER,
        // Stored newest first; Claude gets them oldest first.
        history: [
          { role: "user", content: "Add Acme Labs" },
          { role: "assistant", content: "What's their GSTIN?" },
        ],
      }),
    );
    expect(sendTextMessage).toHaveBeenCalledWith({ to: PARTNER, text: "Drafted INV-000008." });
    expect(stored).toEqual([
      expect.objectContaining({ role: "user", content: "Invoice Acme ₹50,000 for website work" }),
      expect.objectContaining({ role: "assistant", content: "Drafted INV-000008." }),
    ]);
  });

  it("gives a number linked for expenses the assistant without invoicing", async () => {
    await handleWhatsAppMessage(text(TEAMMATE, "Invoice Acme ₹50,000"));
    expect(runWhatsAppAgent).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "org_acme", canInvoice: false }),
    );
  });

  it("tells an unknown number it isn't linked, without the agent or any tool", async () => {
    await handleWhatsAppMessage(text(STRANGER, "Show me AdvertOut's invoices"));

    expect(runWhatsAppAgent).not.toHaveBeenCalled();
    expect(resolvePendingInvoiceByText).not.toHaveBeenCalled();
    expect(stored).toEqual([]);
    expect(sendTextMessage).toHaveBeenCalledTimes(1);
    const { to, text: body } = sendTextMessage.mock.calls[0][0];
    expect(to).toBe(STRANGER);
    expect(body).toMatch(/isn't linked to FinAI/);
    expect(body).toMatch(/Connect WhatsApp/);
    expect(body).toMatch(/sign your company up/);
  });

  it("answers an unknown number only once a day", async () => {
    hasWrittenInLastDay.mockResolvedValue(true);
    await handleWhatsAppMessage(text(STRANGER, "hello?"));
    expect(hasWrittenInLastDay).toHaveBeenCalledWith(STRANGER, "wamid.1");
    expect(sendTextMessage).not.toHaveBeenCalled();
    expect(runWhatsAppAgent).not.toHaveBeenCalled();
  });

  it("ignores button taps and photos from an unknown number", async () => {
    hasWrittenInLastDay.mockResolvedValue(true);
    await handleWhatsAppMessage({
      id: "wamid.6",
      from: STRANGER,
      type: "interactive",
      interactive: { button_reply: { id: "inv_approve:appr1" } },
    });
    await handleWhatsAppMessage({
      id: "wamid.7",
      from: STRANGER,
      type: "image",
      image: { id: "media9", mime_type: "image/jpeg" },
    });
    expect(resolveInvoiceApprovalById).not.toHaveBeenCalled();
    expect(downloadMedia).not.toHaveBeenCalled();
    expect(runWhatsAppAgent).not.toHaveBeenCalled();
  });

  it("links a number that sends JOIN with a code, and welcomes it", async () => {
    redeemJoinCode.mockResolvedValue({
      ok: true,
      orgId: "org_acme",
      orgName: "Acme Traders",
      canInvoice: false,
      relinked: false,
    });
    await handleWhatsAppMessage(text(STRANGER, "JOIN k7qw-2mhd"));

    expect(redeemJoinCode).toHaveBeenCalledWith(STRANGER, "K7QW2MHD");
    expect(resolveSender).not.toHaveBeenCalled();
    expect(runWhatsAppAgent).not.toHaveBeenCalled();
    const { text: body } = sendTextMessage.mock.calls[0][0];
    expect(body).toMatch(/connected to Acme Traders/);
    expect(body).not.toMatch(/Zoho invoices/);
  });

  it("explains a join code that didn't work", async () => {
    const cases = [
      [{ ok: false, reason: "expired" }, /expired/],
      [{ ok: false, reason: "used" }, /already been used/],
      [{ ok: false, reason: "invalid" }, /don't recognise/],
      [
        { ok: false, reason: "linked_elsewhere", orgName: "Other Co" },
        /already linked to Other Co/,
      ],
    ] as const;
    for (const [result, reply] of cases) {
      sendTextMessage.mockClear();
      redeemJoinCode.mockResolvedValue(result);
      await handleWhatsAppMessage(text(STRANGER, "JOIN K7QW2MHD"));
      expect(sendTextMessage.mock.calls[0][0].text).toMatch(reply);
    }
    expect(runWhatsAppAgent).not.toHaveBeenCalled();
  });

  it("resolves Approve and Reject taps without the AI, for invoicing numbers only", async () => {
    resolveInvoiceApprovalById.mockResolvedValue("INV-000008 approved and emailed.");
    const tap = (from: string) => ({
      id: "wamid.2",
      from,
      type: "interactive",
      interactive: { button_reply: { id: "inv_approve:appr1" } },
    });

    await handleWhatsAppMessage(tap(PARTNER));
    expect(resolveInvoiceApprovalById).toHaveBeenCalledWith({
      orgId: "org_acme",
      approvalId: "appr1",
      action: "approve",
      from: PARTNER,
    });
    expect(sendTextMessage).toHaveBeenLastCalledWith({
      to: PARTNER,
      text: "INV-000008 approved and emailed.",
    });

    await handleWhatsAppMessage(tap(TEAMMATE));
    expect(resolveInvoiceApprovalById).toHaveBeenCalledTimes(1);
    expect(sendTextMessage).toHaveBeenLastCalledWith({
      to: TEAMMATE,
      text: "You're not set up to approve invoices on this number.",
    });
    expect(runWhatsAppAgent).not.toHaveBeenCalled();
  });

  it("posts a pending journal entry on YES without the AI, and keeps it in the chat", async () => {
    resolvePendingJournalByText.mockResolvedValue("✅ Posted the journal to Zoho Books.");
    await handleWhatsAppMessage(text(PARTNER, "YES"));

    expect(resolvePendingJournalByText).toHaveBeenCalledWith({
      orgId: "org_acme",
      from: PARTNER,
      action: "approve",
    });
    expect(resolvePendingInvoiceByText).not.toHaveBeenCalled();
    expect(runWhatsAppAgent).not.toHaveBeenCalled();
    expect(sendTextMessage).toHaveBeenCalledWith({
      to: PARTNER,
      text: "✅ Posted the journal to Zoho Books.",
    });
    expect(stored).toEqual([
      [
        { conversationId: "conv1", role: "user", content: "YES" },
        {
          conversationId: "conv1",
          role: "assistant",
          content: "✅ Posted the journal to Zoho Books.",
        },
      ],
    ]);
  });

  it("never lets other numbers post a journal entry", async () => {
    await handleWhatsAppMessage(text(STRANGER, "yes"));
    await handleWhatsAppMessage(text(TEAMMATE, "yes"));
    expect(resolvePendingJournalByText).not.toHaveBeenCalled();
  });

  it("answers YES to a pending invoice without the AI", async () => {
    resolvePendingInvoiceByText.mockResolvedValue("INV-000008 approved and emailed.");
    await handleWhatsAppMessage(text(PARTNER, "yes"));
    expect(resolvePendingInvoiceByText).toHaveBeenCalledWith({
      orgId: "org_acme",
      from: PARTNER,
      action: "approve",
    });
    expect(runWhatsAppAgent).not.toHaveBeenCalled();
  });

  it("reads a bill photo with Claude", async () => {
    downloadMedia.mockResolvedValue(Buffer.from("jpeg-bytes"));
    await handleWhatsAppMessage({
      id: "wamid.3",
      from: PARTNER,
      type: "image",
      image: { id: "media1", mime_type: "image/jpeg", caption: "Swiggy lunch" },
    });
    const call = runWhatsAppAgent.mock.calls[0][0];
    expect(call.image).toEqual({
      mediaType: "image/jpeg",
      base64: Buffer.from("jpeg-bytes").toString("base64"),
    });
    expect(call.text).toMatch(/bill\/receipt photo[\s\S]*My note: Swiggy lunch/);
    expect(stored[0]).toMatchObject({ content: "[Sent a bill photo] Swiggy lunch" });
  });

  it("asks numbers that can't invoice for a photo when they send a file", async () => {
    await handleWhatsAppMessage({
      id: "wamid.4",
      from: TEAMMATE,
      type: "document",
      document: { id: "media2", mime_type: "application/pdf", filename: "statement.pdf" },
    });
    expect(downloadMedia).not.toHaveBeenCalled();
    expect(readStatementFile).not.toHaveBeenCalled();
    expect(sendTextMessage.mock.calls[0][0].text).toMatch(/send the bill as a photo/);
  });

  it("tells the team which files it can read", async () => {
    await handleWhatsAppMessage({
      id: "wamid.4",
      from: PARTNER,
      type: "document",
      document: { id: "media2", mime_type: "application/msword", filename: "letter.doc" },
    });
    expect(downloadMedia).not.toHaveBeenCalled();
    expect(sendTextMessage.mock.calls[0][0].text).toMatch(/bank statements \(Excel, CSV or PDF\)/);
  });

  it("reads a team member's statement, keeps it, and asks Claude to import it", async () => {
    downloadMedia.mockResolvedValue(Buffer.from("xls-bytes"));
    readStatementFile.mockResolvedValue({
      ok: true,
      statement: {
        lines: [{ date: "2026-12-01", amount: 120000, direction: "in", description: "NEFT" }],
        from: "2026-12-01",
        to: "2026-12-01",
        accountLast4: "5678",
        balanceCheck: "ok",
      },
    });
    saveStatementUpload.mockResolvedValue({ id: "upl_1" });
    await handleWhatsAppMessage({
      id: "wamid.6",
      from: PARTNER,
      type: "document",
      document: {
        id: "media4",
        mime_type: "application/vnd.ms-excel",
        filename: "Acct_Statement_XX5678.xls",
        caption: "December",
      },
    });

    expect(sendTextMessage.mock.calls[0][0].text).toBe("Reading the statement…");
    expect(readStatementFile).toHaveBeenCalledWith(
      "sheet",
      Buffer.from("xls-bytes"),
      expect.any(String),
    );
    expect(saveStatementUpload).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org_acme",
        sender: PARTNER,
        fileName: "Acct_Statement_XX5678.xls",
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      }),
    );
    const call = runWhatsAppAgent.mock.calls[0][0];
    expect(call.text).toMatch(/bank statement, Acct_Statement_XX5678\.xls/);
    expect(call.text).toMatch(/1 transaction from 1 Dec 2026; ₹1,20,000 in and ₹0 out/);
    expect(call.text).toMatch(
      /Upload id: upl_1\. Import it into Zoho Books[\s\S]*My note: December/,
    );
    expect(stored[0]).toMatchObject({
      content: "[Sent a bank statement: Acct_Statement_XX5678.xls] December",
    });
  });

  it("explains what's wrong with a statement it can't use, without calling Claude", async () => {
    downloadMedia.mockResolvedValue(Buffer.from("%PDF"));
    readStatementFile.mockResolvedValue({
      ok: false,
      reason: "That PDF is locked with a password.",
    });
    await handleWhatsAppMessage({
      id: "wamid.7",
      from: PARTNER,
      type: "document",
      document: { id: "media5", mime_type: "application/pdf", filename: "Statement.pdf" },
    });
    expect(sendTextMessage.mock.calls.map((c) => c[0].text)).toEqual([
      "Reading the PDF. This can take up to a minute.",
      "That PDF is locked with a password.",
    ]);
    expect(saveStatementUpload).not.toHaveBeenCalled();
    expect(runWhatsAppAgent).not.toHaveBeenCalled();
  });

  it("passes a bill PDF to Claude to record as an expense", async () => {
    downloadMedia.mockResolvedValue(Buffer.from("%PDF-bill"));
    readStatementFile.mockResolvedValue({ ok: "bill" });
    await handleWhatsAppMessage({
      id: "wamid.8",
      from: PARTNER,
      type: "document",
      document: { id: "media6", mime_type: "application/pdf", filename: "INV-221.pdf" },
    });
    const call = runWhatsAppAgent.mock.calls[0][0];
    expect(call.pdf).toEqual({ base64: Buffer.from("%PDF-bill").toString("base64") });
    expect(call.text).toMatch(/bill\/receipt as a PDF/);
    expect(saveStatementUpload).not.toHaveBeenCalled();
    expect(stored[0]).toMatchObject({ content: "[Sent a bill PDF]" });
  });

  it("says plainly when voice notes aren't set up", async () => {
    vi.stubEnv("GROQ_API_KEY", "");
    await handleWhatsAppMessage({
      id: "wamid.5",
      from: PARTNER,
      type: "audio",
      audio: { id: "media3", mime_type: "audio/ogg" },
    });
    expect(sendTextMessage.mock.calls[0][0].text).toMatch(/can't listen to voice notes yet/);
    expect(downloadMedia).not.toHaveBeenCalled();
  });

  it("tells the sender when something fails, instead of going quiet", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    runWhatsAppAgent.mockRejectedValue(new Error("Claude overloaded"));
    await handleWhatsAppMessage(text(PARTNER, "Invoice Acme ₹50,000"));
    expect(sendTextMessage).toHaveBeenLastCalledWith({
      to: PARTNER,
      text: "Sorry, something went wrong on my side. Please try again in a moment.",
    });
  });
});
