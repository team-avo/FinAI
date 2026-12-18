import { describe, expect, it } from "vitest";
import type { GmailMessage } from "./google";
import { gmailBillQuery, gmailInboundId, isGmailInboundId, parseGmailMessage } from "./message";

const b64 = (s: string) => Buffer.from(s).toString("base64url");

describe("gmailBillQuery", () => {
  const now = new Date("2026-12-18T10:00:00Z");

  it("looks only after the connection, and never further back than three days", () => {
    const connected = new Date("2026-12-18T09:00:00Z");
    expect(gmailBillQuery(connected, now)).toContain(`after:${connected.getTime() / 1000}`);
    const old = new Date("2026-11-01T00:00:00Z");
    const threeDays = (now.getTime() - 3 * 24 * 60 * 60 * 1000) / 1000;
    expect(gmailBillQuery(old, now)).toContain(`after:${threeDays}`);
  });

  it("asks only for bill-like email, never sent mail or drafts", () => {
    const q = gmailBillQuery(now, now);
    expect(q).toContain("-in:sent");
    expect(q).toContain("-in:drafts");
    expect(q).toContain("filename:pdf");
    expect(q).toContain("subject:(invoice OR receipt OR bill)");
  });
});

describe("gmail inbound ids", () => {
  it("names the connection and the message, within the column's 64 characters", () => {
    const id = gmailInboundId("k3j9x0abcd12efgh", "18c2f3a4b5d6e7f8");
    expect(id).toBe("gmail:k3j9x0abcd12efgh:18c2f3a4b5d6e7f8");
    expect(id.length).toBeLessThanOrEqual(64);
    expect(isGmailInboundId(id)).toBe(true);
    expect(isGmailInboundId("4ef9a7c2-resend-id")).toBe(false);
  });
});

describe("parseGmailMessage", () => {
  const msg: GmailMessage = {
    id: "m1",
    internalDate: "1797600000000",
    payload: {
      mimeType: "multipart/mixed",
      headers: [
        { name: "Subject", value: "Tax invoice INV-221" },
        { name: "From", value: "Acme Supplies <billing@acme.in>" },
      ],
      parts: [
        {
          mimeType: "multipart/alternative",
          parts: [
            { mimeType: "text/plain", body: { data: b64("Please find the invoice attached.") } },
            { mimeType: "text/html", body: { data: b64("<p>Please find the invoice</p>") } },
          ],
        },
        {
          mimeType: "application/pdf",
          filename: "INV-221.pdf",
          headers: [{ name: "Content-Disposition", value: 'attachment; filename="INV-221.pdf"' }],
          body: { attachmentId: "att1", size: 52_000 },
        },
        {
          mimeType: "image/png",
          filename: "logo.png",
          headers: [{ name: "Content-Disposition", value: "inline" }],
          body: { data: b64("png-bytes"), size: 9 },
        },
      ],
    },
  };

  it("finds the subject, sender, text and every attachment", () => {
    const p = parseGmailMessage(msg);
    expect(p.subject).toBe("Tax invoice INV-221");
    expect(p.from).toBe("Acme Supplies <billing@acme.in>");
    expect(p.text).toBe("Please find the invoice attached.");
    expect(p.html).toContain("<p>");
    expect(p.attachments).toEqual([
      {
        filename: "INV-221.pdf",
        contentType: "application/pdf",
        size: 52_000,
        disposition: "attachment",
        attachmentId: "att1",
        data: null,
      },
      {
        filename: "logo.png",
        contentType: "image/png",
        size: 9,
        disposition: "inline",
        attachmentId: null,
        data: Buffer.from("png-bytes"),
      },
    ]);
  });

  it("copes with a message that has no parts", () => {
    const p = parseGmailMessage({
      id: "m2",
      payload: { mimeType: "text/plain", body: { data: b64("hi") } },
    });
    expect(p).toMatchObject({ subject: "", from: "", text: "hi", attachments: [] });
  });
});
