import { PDFDocument } from "@cantoo/pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";

const stream = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ai/claude", () => ({ anthropic: () => ({ messages: { stream } }) }));

import {
  fromPdfReading,
  isEncryptedPdf,
  type PdfReading,
  readStatementPdf,
  unlockPdf,
} from "./statement-pdf";

const TODAY = "2026-12-14";

const reading = (
  lines: PdfReading["lines"],
  kind: PdfReading["kind"] = "bank_statement",
): PdfReading => ({
  kind,
  accountLast4: "XXXX5678",
  lines,
});

const line = (
  date: string,
  moneyIn: number | null,
  moneyOut: number | null,
  balance: number | null,
  description = "NEFT",
) => ({ date, description, reference: null, moneyIn, moneyOut, balance });

describe("fromPdfReading", () => {
  it("turns Claude's reading into checked lines", () => {
    const result = fromPdfReading(
      reading([line("2026-12-01", 120000, null, 220000), line("2026-12-02", null, 25000, 195000)]),
      TODAY,
    );
    expect(result).toMatchObject({
      ok: true,
      statement: { from: "2026-12-01", to: "2026-12-02", accountLast4: "5678", balanceCheck: "ok" },
    });
  });

  it("refuses a reading whose running balance doesn't add up", () => {
    const result = fromPdfReading(
      reading([line("2026-12-01", 120000, null, 220000), line("2026-12-02", null, 25000, 190000)]),
      TODAY,
    );
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/misread a line/) });
  });

  it("refuses a line with money both in and out", () => {
    expect(fromPdfReading(reading([line("2026-12-01", 100, 100, null)]), TODAY)).toMatchObject({
      ok: false,
    });
  });

  it("hands bills back, and turns away anything else", () => {
    expect(fromPdfReading(reading([], "bill_or_invoice"), TODAY)).toEqual({ ok: "bill" });
    expect(fromPdfReading(reading([], "other"), TODAY)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/doesn't look like a bank statement or a bill/),
    });
  });
});

/** A one-page PDF, locked the way banks lock emailed statements. */
async function makePdf(lock?: {
  userPassword: string;
  algorithm?: "AES-256" | "AES-128" | "RC4-128" | "RC4-40";
}): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage().drawText("HDFC BANK statement for testing");
  if (lock) {
    doc.encrypt({
      userPassword: lock.userPassword,
      ownerPassword: "owner-only-secret",
      algorithm: lock.algorithm ?? "AES-256",
      allowWeakCryptography: lock.algorithm?.startsWith("RC4") ?? false,
    });
  }
  return Buffer.from(await doc.save());
}

describe("unlockPdf", () => {
  it("passes an unlocked PDF straight through", async () => {
    const pdf = await makePdf();
    expect(isEncryptedPdf(pdf)).toBe(false);
    expect(await unlockPdf(pdf)).toEqual({ ok: true, pdf });
  });

  it.each([
    "AES-256",
    "AES-128",
    "RC4-128",
    "RC4-40",
  ] as const)("opens a %s-locked PDF with the right password, and only with it", async (algorithm) => {
    const pdf = await makePdf({ userPassword: "ABCD1234", algorithm });
    expect(isEncryptedPdf(pdf)).toBe(true);
    expect(await unlockPdf(pdf)).toEqual({ ok: false, reason: "needs_password" });
    expect(await unlockPdf(pdf, "abcd1234")).toEqual({ ok: false, reason: "wrong_password" });

    const opened = await unlockPdf(pdf, "ABCD1234");
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(isEncryptedPdf(opened.pdf)).toBe(false);
    expect((await PDFDocument.load(opened.pdf)).getPageCount()).toBe(1);
  });

  it("opens a PDF that's only locked against printing without asking", async () => {
    const pdf = await makePdf({ userPassword: "" });
    expect(isEncryptedPdf(pdf)).toBe(true);
    const opened = await unlockPdf(pdf);
    expect(opened.ok).toBe(true);
  });

  it("gives up on a broken file", async () => {
    const broken = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Encrypt 5 0 R >>\nendobj");
    expect(await unlockPdf(broken, "x")).toEqual({ ok: false, reason: "unreadable" });
  });
});

describe("readStatementPdf", () => {
  beforeEach(() => stream.mockReset());

  it("asks for the password of a locked PDF without sending it to Claude", async () => {
    const pdf = await makePdf({ userPassword: "ABCD1234" });
    expect(await readStatementPdf(pdf, TODAY)).toEqual({ ok: "locked", wrongPassword: false });
    expect(await readStatementPdf(pdf, TODAY, "nope")).toEqual({
      ok: "locked",
      wrongPassword: true,
    });
    expect(stream).not.toHaveBeenCalled();
  });

  it("sends Claude the unlocked copy once the password is right", async () => {
    stream.mockReturnValue({
      finalMessage: async () => ({
        stop_reason: "end_turn",
        parsed_output: reading([line("2026-12-01", 500, null, 1500)]),
      }),
    });
    const pdf = await makePdf({ userPassword: "ABCD1234" });
    expect((await readStatementPdf(pdf, TODAY, "ABCD1234")).ok).toBe(true);
    const sent = Buffer.from(stream.mock.calls[0][0].messages[0].content[0].source.data, "base64");
    expect(isEncryptedPdf(sent)).toBe(false);
  });

  it("hands back a bill with the (unlocked) PDF, for expense recording", async () => {
    stream.mockReturnValue({
      finalMessage: async () => ({
        stop_reason: "end_turn",
        parsed_output: reading([], "bill_or_invoice"),
      }),
    });
    const pdf = await makePdf({ userPassword: "ABCD1234" });
    const result = await readStatementPdf(pdf, TODAY, "ABCD1234");
    expect(result.ok).toBe("bill");
    if (result.ok === "bill") expect(isEncryptedPdf(result.pdf)).toBe(false);
  });

  it("says the statement is too long when Claude runs out of room", async () => {
    stream.mockReturnValue({
      finalMessage: async () => ({ stop_reason: "max_tokens", parsed_output: null }),
    });
    expect(await readStatementPdf(Buffer.from("%PDF-1.7"), TODAY)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/too long/),
    });
  });

  it("reads the PDF with Claude and checks the result", async () => {
    stream.mockReturnValue({
      finalMessage: async () => ({
        stop_reason: "end_turn",
        parsed_output: reading([
          line("2026-12-01", 500, null, 1500),
          line("2026-12-02", null, 200, 1300),
        ]),
      }),
    });
    const result = await readStatementPdf(Buffer.from("%PDF-1.7"), TODAY);
    expect(result.ok).toBe(true);
    const request = stream.mock.calls.at(-1)?.[0];
    expect(request.messages[0].content[0]).toMatchObject({
      type: "document",
      source: { type: "base64", media_type: "application/pdf" },
    });
    expect(request.output_config.format.type).toBe("json_schema");
  });
});
