import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { PDFDocument } from "@cantoo/pdf-lib";
import { z } from "zod";
import { anthropic } from "@/lib/ai/claude";
import {
  finishStatement,
  parseStatementDate,
  type StatementLine,
  type StatementResult,
} from "./statement";

/**
 * Reading a PDF that someone sent on WhatsApp: is it a bank statement, a bill,
 * or something else, and if it's a statement, every transaction on it.
 *
 * Claude copies the lines out of the PDF. The running balances the statement
 * prints are then checked line by line (in finishStatement), so a misread
 * amount or a skipped line stops the import instead of reaching the books.
 */

// A fast model: the whole WhatsApp reply has to finish inside the webhook's
// time limit, and copying lines needs accuracy, not deep reasoning. The
// balance check above catches what it gets wrong.
export const STATEMENT_PDF_MODEL = "claude-haiku-5-5";

/** Claude takes requests up to 32 MB; a PDF grows by a third in base64. */
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const READ_TIMEOUT_MS = 150_000;

const SEND_SHEET = "Please send the Excel or CSV download from net banking instead.";

const PdfReading = z.object({
  kind: z.enum(["bank_statement", "credit_card_statement", "bill_or_invoice", "other"]),
  accountLast4: z
    .string()
    .nullable()
    .describe("Last four digits of the account or card number printed on the statement."),
  lines: z.array(
    z.object({
      date: z.string().describe("Transaction date as YYYY-MM-DD. Statement dates are day first."),
      description: z.string().describe("The narration or description, as printed."),
      reference: z.string().nullable().describe("Cheque or reference number, if printed."),
      moneyOut: z.number().nullable().describe("Withdrawal or debit amount in rupees."),
      moneyIn: z.number().nullable().describe("Deposit or credit amount in rupees."),
      balance: z.number().nullable().describe("Running balance printed after this line."),
    }),
  ),
});
export type PdfReading = z.infer<typeof PdfReading>;

const INSTRUCTIONS = `This PDF was sent to an Indian business's accounting assistant. First say what it is.

If it is a bank account or credit card statement, copy out every transaction line, in the order printed:
- date as YYYY-MM-DD (dates on Indian statements are day first: 01/12/26 is 1 December 2026)
- the narration exactly as printed, joined into one line if it wraps
- the cheque or reference number, if there is one
- the withdrawal/debit amount as moneyOut, or the deposit/credit amount as moneyIn, as plain numbers without commas
- the running balance printed after the line, if there is one (negative if marked Dr on a bank account)
Copy every line on every page. Never skip, merge, round or invent a line. Leave out opening balance, closing balance, totals and summary rows.

If it is not a statement, give its kind, accountLast4 null and an empty lines list.`;

export type PdfResult =
  | StatementResult
  /** A bill, not a statement: the (unlocked) PDF goes to expense recording. */
  | { ok: "bill"; pdf: Buffer }
  /** Locked with a password, and the one given (if any) didn't open it. */
  | { ok: "locked"; wrongPassword: boolean };

/** Whether a PDF is encrypted. Some are only locked against printing and open without a password. */
export function isEncryptedPdf(buffer: Buffer): boolean {
  return buffer.includes("/Encrypt");
}

export type UnlockResult =
  | { ok: true; pdf: Buffer }
  | { ok: false; reason: "needs_password" | "wrong_password" | "unreadable" };

/**
 * Open a password-locked PDF and return an unlocked copy, for reading only.
 * The password is used here and nowhere else: never stored, logged or sent
 * to the AI.
 */
export async function unlockPdf(buffer: Buffer, password?: string): Promise<UnlockResult> {
  if (!isEncryptedPdf(buffer)) return { ok: true, pdf: buffer };
  try {
    const opened = await PDFDocument.load(buffer, { password: password ?? "" });
    // Saving the opened file can lock it again with the same password, so
    // copy its pages into a new, unlocked one.
    const copy = await PDFDocument.create();
    for (const page of await copy.copyPages(opened, opened.getPageIndices())) copy.addPage(page);
    return { ok: true, pdf: Buffer.from(await copy.save()) };
  } catch (err) {
    // pdf-lib says "NEEDS PASSWORD" or "Password incorrect".
    if (/password/i.test(err instanceof Error ? err.message : "")) {
      return { ok: false, reason: password ? "wrong_password" : "needs_password" };
    }
    console.error("[statement-pdf] couldn't open an encrypted PDF:", err);
    return { ok: false, reason: "unreadable" };
  }
}

/** Convert Claude's reading into checked statement lines. */
export function fromPdfReading(
  reading: PdfReading,
  today: string,
): StatementResult | { ok: "bill" } {
  if (reading.kind === "bill_or_invoice") return { ok: "bill" };
  if (reading.kind === "other") {
    return {
      ok: false,
      reason:
        "That PDF doesn't look like a bank statement or a bill. I can read bank and credit card statements, and bills.",
    };
  }
  const lines: StatementLine[] = [];
  for (const l of reading.lines) {
    const date = parseStatementDate(l.date);
    const out = Math.abs(l.moneyOut ?? 0);
    const inn = Math.abs(l.moneyIn ?? 0);
    if (!date || (out > 0 && inn > 0)) {
      return {
        ok: false,
        reason: `I couldn't read every line of that statement clearly. ${SEND_SHEET}`,
      };
    }
    if (!(out > 0 || inn > 0)) continue;
    const line: StatementLine = {
      date,
      amount: Math.round((out || inn) * 100) / 100,
      direction: out > 0 ? "out" : "in",
      description: l.description.replace(/\s+/g, " ").trim().slice(0, 500),
    };
    const ref = l.reference?.trim();
    if (ref && !/^0+$/.test(ref)) line.reference = ref.slice(0, 100);
    if (l.balance !== null) line.balance = l.balance;
    lines.push(line);
  }
  const last4 = reading.accountLast4?.replace(/\D/g, "").slice(-4);
  const result = finishStatement(lines, last4 && last4.length === 4 ? last4 : undefined, today);
  if (!result.ok && result.reason.includes("running balance")) {
    return {
      ok: false,
      reason: `The running balance on that PDF doesn't add up line by line as I read it, so I may have misread a line. ${SEND_SHEET}`,
    };
  }
  return result;
}

/**
 * Read a PDF statement (or recognise a bill). A password-locked PDF is opened
 * with `password` first; without the right one it comes back as locked.
 */
export async function readStatementPdf(
  buffer: Buffer,
  today: string,
  password?: string,
): Promise<PdfResult> {
  if (buffer.length > MAX_PDF_BYTES) {
    return { ok: false, reason: `That PDF is too large for me to read. ${SEND_SHEET}` };
  }
  const unlocked = await unlockPdf(buffer, password);
  if (!unlocked.ok) {
    if (unlocked.reason === "unreadable") {
      return { ok: false, reason: `I couldn't open that PDF. ${SEND_SHEET}` };
    }
    return { ok: "locked", wrongPassword: unlocked.reason === "wrong_password" };
  }
  const pdf = unlocked.pdf;

  let message: Awaited<ReturnType<ReturnType<typeof read>["finalMessage"]>>;
  try {
    message = await read(pdf).finalMessage();
  } catch (err) {
    console.error("[statement-pdf] couldn't read the PDF:", err);
    return { ok: false, reason: `I couldn't read that PDF just now. ${SEND_SHEET}` };
  }
  if (message.stop_reason === "max_tokens") {
    return {
      ok: false,
      reason: `That statement is too long for me to read as a PDF. ${SEND_SHEET}`,
    };
  }
  if (message.stop_reason === "refusal" || !message.parsed_output) {
    return { ok: false, reason: `I couldn't read that PDF. ${SEND_SHEET}` };
  }
  const result = fromPdfReading(message.parsed_output, today);
  return result.ok === "bill" ? { ok: "bill", pdf } : result;
}

function read(buffer: Buffer) {
  return anthropic().messages.stream(
    {
      model: STATEMENT_PDF_MODEL,
      max_tokens: 64000,
      output_config: { format: zodOutputFormat(PdfReading) },
      messages: [
        {
          role: "user",
          content: [
            {
              type: "document",
              source: {
                type: "base64",
                media_type: "application/pdf",
                data: buffer.toString("base64"),
              },
            },
            { type: "text", text: INSTRUCTIONS },
          ],
        },
      ],
    },
    { timeout: READ_TIMEOUT_MS },
  );
}
