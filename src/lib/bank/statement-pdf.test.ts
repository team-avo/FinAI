import { describe, expect, it, vi } from "vitest";

const stream = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ai/claude", () => ({ anthropic: () => ({ messages: { stream } }) }));

import { fromPdfReading, type PdfReading, readStatementPdf } from "./statement-pdf";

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

describe("readStatementPdf", () => {
  it("turns away a password-protected PDF without sending it to Claude", async () => {
    const pdf = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Encrypt 5 0 R >>\nendobj");
    expect(await readStatementPdf(pdf, TODAY)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/locked with a password/),
    });
    expect(stream).not.toHaveBeenCalled();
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
