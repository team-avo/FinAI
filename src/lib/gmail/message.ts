import type { GmailMessage, GmailPart } from "./google";

/**
 * Pure helpers for the Gmail scan: which emails to open, and turning Gmail's
 * message format into the subject, text and attachments the bill reader takes.
 */

/** How far back a scan looks, at most. Older bills are left alone. */
export const SCAN_LOOKBACK_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * The Gmail search for emails that may be a vendor's bill: a PDF or photo
 * with invoice words in it, or an invoice, receipt or bill in the subject.
 * Email the person sent, drafts and chats are left out (spam and trash are
 * left out by Gmail itself). Everything else in the inbox is never opened.
 */
export function gmailBillQuery(scanFrom: Date, now = new Date()): string {
  const from = Math.max(scanFrom.getTime(), now.getTime() - SCAN_LOOKBACK_MS);
  return [
    `after:${Math.floor(from / 1000)}`,
    "-in:sent -in:drafts -in:chats -from:me",
    "((has:attachment (filename:pdf OR filename:jpg OR filename:jpeg OR filename:png)" +
      " (invoice OR bill OR receipt OR GST OR GSTIN))" +
      " OR subject:(invoice OR receipt OR bill))",
  ].join(" ");
}

/** inbound_bill_emails.id of a Gmail message: one per connection and message. */
export function gmailInboundId(connectionId: string, messageId: string): string {
  return `gmail:${connectionId}:${messageId}`;
}

export function isGmailInboundId(id: string): boolean {
  return id.startsWith("gmail:");
}

export interface ParsedAttachment {
  filename: string | null;
  contentType: string;
  size: number;
  disposition: string | null;
  /** Fetch it with this id, unless Gmail sent the bytes inline. */
  attachmentId: string | null;
  data: Buffer | null;
}

export interface ParsedGmailMessage {
  subject: string;
  /** The From header as written, e.g. `Acme Ltd <billing@acme.in>`. */
  from: string;
  text: string | null;
  html: string | null;
  attachments: ParsedAttachment[];
}

function header(part: GmailPart | undefined, name: string): string | null {
  const h = part?.headers?.find((x) => x.name.toLowerCase() === name);
  return h?.value ?? null;
}

const decode = (data: string) => Buffer.from(data, "base64url");

export function parseGmailMessage(msg: GmailMessage): ParsedGmailMessage {
  const out: ParsedGmailMessage = {
    subject: header(msg.payload, "subject") ?? "",
    from: header(msg.payload, "from") ?? "",
    text: null,
    html: null,
    attachments: [],
  };

  const walk = (part: GmailPart) => {
    const type = (part.mimeType ?? "").toLowerCase();
    const isFile = Boolean(part.filename) || Boolean(part.body?.attachmentId);
    if (isFile && !type.startsWith("multipart/")) {
      const disposition = header(part, "content-disposition");
      out.attachments.push({
        filename: part.filename || null,
        contentType: type || "application/octet-stream",
        size: part.body?.size ?? 0,
        disposition: disposition ? disposition.split(";")[0].trim().toLowerCase() : null,
        attachmentId: part.body?.attachmentId ?? null,
        data: part.body?.attachmentId || !part.body?.data ? null : decode(part.body.data),
      });
    } else if (type === "text/plain" && part.body?.data && out.text === null) {
      out.text = decode(part.body.data).toString("utf8");
    } else if (type === "text/html" && part.body?.data && out.html === null) {
      out.html = decode(part.body.data).toString("utf8");
    }
    for (const child of part.parts ?? []) walk(child);
  };
  if (msg.payload) walk(msg.payload);
  return out;
}
