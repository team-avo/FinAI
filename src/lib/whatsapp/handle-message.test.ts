import { createHash } from "node:crypto";
import { PDFDocument } from "@cantoo/pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendTextMessage = vi.hoisted(() => vi.fn());
const downloadMedia = vi.hoisted(() => vi.fn());
const showTyping = vi.hoisted(() => vi.fn());
const runWhatsAppAgent = vi.hoisted(() => vi.fn());
const resolveInvoiceApprovalById = vi.hoisted(() => vi.fn());
const resolvePendingInvoiceByText = vi.hoisted(() => vi.fn());
const stored = vi.hoisted(() => [] as unknown[]);
const history = vi.hoisted(() => ({ rows: [] as unknown[] }));
const readStatementFile = vi.hoisted(() => vi.fn());
const saveStatementUpload = vi.hoisted(() => vi.fn());
const saveLockedStatement = vi.hoisted(() => vi.fn());
const findLockedStatement = vi.hoisted(() => vi.fn());
const dropLockedStatement = vi.hoisted(() => vi.fn());

vi.mock("./client", () => ({ sendTextMessage, downloadMedia, showTyping }));
vi.mock("./transcribe", () => ({ transcribeAudio: vi.fn() }));
vi.mock("@/lib/bank/statement-upload", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bank/statement-upload")>()),
  readStatementFile,
  saveStatementUpload,
  saveLockedStatement,
  findLockedStatement,
  dropLockedStatement,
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

import { isEncryptedPdf } from "@/lib/bank/statement-pdf";
import { handleWhatsAppMessage } from "./handle-message";

const PARTNER = "919800000001";
const STRANGER = "919800000002";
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
  vi.stubEnv("WHATSAPP_INVOICE_SENDERS", PARTNER);
  sendTextMessage.mockResolvedValue({});
  showTyping.mockResolvedValue({});
  runWhatsAppAgent.mockResolvedValue("Drafted INV-000008.");
  resolvePendingInvoiceByText.mockResolvedValue(null);
  findLockedStatement.mockResolvedValue(null);
});

/** A one-page PDF locked with a password, as banks email statements. */
async function lockedPdf(password = "ABCD1234"): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage().drawText("HDFC BANK statement");
  doc.encrypt({ userPassword: password, ownerPassword: "bank-owner" });
  return Buffer.from(await doc.save());
}

const statementRead = {
  ok: true,
  statement: {
    lines: [{ date: "2026-12-01", amount: 120000, direction: "in", description: "NEFT" }],
    from: "2026-12-01",
    to: "2026-12-01",
    accountLast4: "5678",
    balanceCheck: "ok",
  },
};

const pdfMessage = (caption?: string) => ({
  id: "wamid.9",
  from: PARTNER,
  type: "document",
  document: { id: "media9", mime_type: "application/pdf", filename: "Statement.pdf", caption },
});
afterEach(() => vi.unstubAllEnvs());

describe("handleWhatsAppMessage", () => {
  it("lets an allowed partner add clients and invoice, and replies with the answer", async () => {
    history.rows = [
      { role: "assistant", content: "What's their GSTIN?" },
      { role: "user", content: "Add Acme Labs" },
    ];
    await handleWhatsAppMessage(text(PARTNER, "Invoice Acme ₹50,000 for website work"));

    expect(runWhatsAppAgent).toHaveBeenCalledWith(
      expect.objectContaining({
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

  it("shows typing while it works, only for messages it answers, and never lets that block the reply", async () => {
    await handleWhatsAppMessage(text(PARTNER, "What's my P&L?"));
    expect(showTyping).toHaveBeenCalledWith("wamid.1");
    expect(showTyping.mock.invocationCallOrder[0]).toBeLessThan(
      runWhatsAppAgent.mock.invocationCallOrder[0],
    );

    showTyping.mockClear();
    sendTextMessage.mockClear();
    await handleWhatsAppMessage({ id: "wamid.2", from: PARTNER, type: "reaction" });
    await handleWhatsAppMessage(text(PARTNER, "   "));
    expect(showTyping).not.toHaveBeenCalled();

    // WhatsApp refusing the indicator, even outright, still gets the answer out.
    showTyping.mockRejectedValueOnce(new Error("WhatsApp API error"));
    await handleWhatsAppMessage(text(PARTNER, "hi"));
    showTyping.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    await handleWhatsAppMessage(text(PARTNER, "hi again"));
    expect(sendTextMessage).toHaveBeenCalledTimes(2);
    expect(sendTextMessage).toHaveBeenLastCalledWith({ to: PARTNER, text: "Drafted INV-000008." });
  });

  it("renews the typing indicator during long work, and stops when done", async () => {
    vi.useFakeTimers();
    try {
      let finish = () => {};
      runWhatsAppAgent.mockReturnValueOnce(
        new Promise<string>((resolve) => {
          finish = () => resolve("Done.");
        }),
      );
      const handling = handleWhatsAppMessage(text(PARTNER, "Import my statement"));
      await vi.advanceTimersByTimeAsync(45_000);
      expect(showTyping).toHaveBeenCalledTimes(3);
      finish();
      await handling;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(showTyping).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives other numbers the assistant without invoicing", async () => {
    await handleWhatsAppMessage(text(STRANGER, "Invoice Acme ₹50,000"));
    expect(runWhatsAppAgent).toHaveBeenCalledWith(expect.objectContaining({ canInvoice: false }));
  });

  it("resolves Approve and Reject taps without the AI, for allowed numbers only", async () => {
    resolveInvoiceApprovalById.mockResolvedValue("INV-000008 approved and emailed.");
    const tap = (from: string) => ({
      id: "wamid.2",
      from,
      type: "interactive",
      interactive: { button_reply: { id: "inv_approve:appr1" } },
    });

    await handleWhatsAppMessage(tap(PARTNER));
    expect(resolveInvoiceApprovalById).toHaveBeenCalledWith({
      approvalId: "appr1",
      action: "approve",
      from: PARTNER,
    });
    expect(sendTextMessage).toHaveBeenLastCalledWith({
      to: PARTNER,
      text: "INV-000008 approved and emailed.",
    });

    await handleWhatsAppMessage(tap(STRANGER));
    expect(resolveInvoiceApprovalById).toHaveBeenCalledTimes(1);
    expect(sendTextMessage).toHaveBeenLastCalledWith({
      to: STRANGER,
      text: "You're not set up to approve invoices on this number.",
    });
    expect(runWhatsAppAgent).not.toHaveBeenCalled();
  });

  it("answers YES to a pending invoice without the AI", async () => {
    resolvePendingInvoiceByText.mockResolvedValue("INV-000008 approved and emailed.");
    await handleWhatsAppMessage(text(PARTNER, "yes"));
    expect(resolvePendingInvoiceByText).toHaveBeenCalledWith({ from: PARTNER, action: "approve" });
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

  it("asks other numbers for a photo when they send a file", async () => {
    await handleWhatsAppMessage({
      id: "wamid.4",
      from: STRANGER,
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
        orgId: "advertout",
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
      reason: "That PDF doesn't look like a bank statement or a bill.",
    });
    await handleWhatsAppMessage({
      id: "wamid.7",
      from: PARTNER,
      type: "document",
      document: { id: "media5", mime_type: "application/pdf", filename: "Statement.pdf" },
    });
    expect(sendTextMessage.mock.calls.map((c) => c[0].text)).toEqual([
      "Reading the PDF. This can take up to a minute.",
      "That PDF doesn't look like a bank statement or a bill.",
    ]);
    expect(saveStatementUpload).not.toHaveBeenCalled();
    expect(runWhatsAppAgent).not.toHaveBeenCalled();
  });

  it("passes a bill PDF to Claude to record as an expense", async () => {
    downloadMedia.mockResolvedValue(Buffer.from("%PDF-bill"));
    readStatementFile.mockResolvedValue({ ok: "bill", pdf: Buffer.from("%PDF-bill-read") });
    await handleWhatsAppMessage({
      id: "wamid.8",
      from: PARTNER,
      type: "document",
      document: { id: "media6", mime_type: "application/pdf", filename: "INV-221.pdf" },
    });
    const call = runWhatsAppAgent.mock.calls[0][0];
    expect(call.pdf).toEqual({ base64: Buffer.from("%PDF-bill-read").toString("base64") });
    expect(call.text).toMatch(/bill\/receipt as a PDF/);
    expect(saveStatementUpload).not.toHaveBeenCalled();
    expect(stored[0]).toMatchObject({ content: "[Sent a bill PDF]" });
  });

  it("asks for the password of a locked PDF, keeping the file, without calling Claude", async () => {
    const pdf = await lockedPdf();
    downloadMedia.mockResolvedValue(pdf);
    await handleWhatsAppMessage(pdfMessage());

    expect(saveLockedStatement).toHaveBeenCalledWith({
      orgId: "advertout",
      sender: PARTNER,
      fileName: "Statement.pdf",
      file: pdf,
      caption: "",
    });
    expect(sendTextMessage.mock.calls.map((c) => c[0].text)).toEqual([
      expect.stringMatching(/locked with a password\. Reply with just the password/),
    ]);
    expect(readStatementFile).not.toHaveBeenCalled();
    expect(runWhatsAppAgent).not.toHaveBeenCalled();
    expect(stored).toEqual([]);
  });

  it("opens a PDF with the password written in its message, which goes no further", async () => {
    const pdf = await lockedPdf();
    downloadMedia.mockResolvedValue(pdf);
    readStatementFile.mockResolvedValue(statementRead);
    saveStatementUpload.mockResolvedValue({ id: "upl_2" });
    await handleWhatsAppMessage(pdfMessage("HDFC current account, password: ABCD1234"));

    expect(saveLockedStatement).not.toHaveBeenCalled();
    const [kind, file] = readStatementFile.mock.calls[0];
    expect(kind).toBe("pdf");
    expect(isEncryptedPdf(file)).toBe(false);
    expect(saveStatementUpload).toHaveBeenCalledWith(
      expect.objectContaining({ sha256: createHash("sha256").update(pdf).digest("hex") }),
    );
    const call = runWhatsAppAgent.mock.calls[0][0];
    expect(call.text).toMatch(/My note: HDFC current account$/);
    expect(JSON.stringify([stored, runWhatsAppAgent.mock.calls])).not.toContain("ABCD1234");
  });

  it("opens a waiting PDF with the password sent next, and never keeps or shares it", async () => {
    findLockedStatement.mockResolvedValue({
      id: "lock1",
      fileName: "Statement.pdf",
      file: await lockedPdf(),
      fileSha256: "f".repeat(64),
      caption: "HDFC current account",
    });
    readStatementFile.mockResolvedValue(statementRead);
    saveStatementUpload.mockResolvedValue({ id: "upl_3" });
    await handleWhatsAppMessage(text(PARTNER, "ABCD1234"));

    expect(dropLockedStatement).toHaveBeenCalledWith("lock1");
    expect(sendTextMessage.mock.calls[0][0].text).toMatch(/^That opened it/);
    expect(isEncryptedPdf(readStatementFile.mock.calls[0][1])).toBe(false);
    expect(saveStatementUpload).toHaveBeenCalledWith(
      expect.objectContaining({ sha256: "f".repeat(64), fileName: "Statement.pdf" }),
    );
    const call = runWhatsAppAgent.mock.calls[0][0];
    expect(call.text).toMatch(/Upload id: upl_3[\s\S]*My note: HDFC current account/);
    expect(stored[0]).toMatchObject({
      content:
        "[Sent the password for Statement.pdf] [Sent a bank statement: Statement.pdf] HDFC current account",
    });
    expect(JSON.stringify([stored, runWhatsAppAgent.mock.calls])).not.toContain("ABCD1234");
  });

  it("says when the password is wrong, keeps the file waiting, and stores nothing", async () => {
    findLockedStatement.mockResolvedValue({
      id: "lock1",
      fileName: "Statement.pdf",
      file: await lockedPdf(),
      fileSha256: "f".repeat(64),
      caption: null,
    });
    await handleWhatsAppMessage(text(PARTNER, "abcd1234"));

    expect(sendTextMessage.mock.calls.map((c) => c[0].text)).toEqual([
      expect.stringMatching(/didn't open the PDF/),
    ]);
    expect(dropLockedStatement).not.toHaveBeenCalled();
    expect(runWhatsAppAgent).not.toHaveBeenCalled();
    expect(stored).toEqual([]);
  });

  it("drops a waiting PDF on CANCEL", async () => {
    findLockedStatement.mockResolvedValue({
      id: "lock1",
      fileName: "Statement.pdf",
      file: await lockedPdf(),
      fileSha256: "f".repeat(64),
      caption: null,
    });
    await handleWhatsAppMessage(text(PARTNER, "cancel"));
    expect(dropLockedStatement).toHaveBeenCalledWith("lock1");
    expect(sendTextMessage.mock.calls[0][0].text).toBe("OK, I've dropped Statement.pdf.");
    expect(runWhatsAppAgent).not.toHaveBeenCalled();
  });

  it("only treats a one-word message from the team as a password", async () => {
    await handleWhatsAppMessage(text(PARTNER, "What came in this week?"));
    await handleWhatsAppMessage(text(STRANGER, "ABCD1234"));
    expect(findLockedStatement).not.toHaveBeenCalled();
    expect(runWhatsAppAgent).toHaveBeenCalledTimes(2);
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
