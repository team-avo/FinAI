import { and, eq, gt } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { whatsappInboundMessages, whatsappLinks } from "@/lib/db/schema";
import {
  sendApprovalButtons,
  sendDocument,
  sendTemplateMessage,
  sendTextMessage,
  uploadMedia,
} from "@/lib/whatsapp/client";
import { normalizePhone } from "@/lib/whatsapp/invoice-sender";
import {
  BILL_APPROVE_PREFIX,
  BILL_REJECT_PREFIX,
  type BillPayload,
  billAlertText,
  billTemplateParams,
  vendorLabel,
} from "./payload";

/**
 * WhatsApp messages about forwarded invoices.
 *
 * Meta lets a business send free-form messages (text, PDFs, buttons) only
 * within 24 hours of the person's last message. Outside that window only an
 * approved template goes through, so the alert falls back to the
 * WHATSAPP_BILL_TEMPLATE template with YES / NO quick replies.
 */

/** A little under Meta's 24 hours, so a message sent now can't land just outside it. */
const SESSION_MS = 23.5 * 60 * 60 * 1000;

/**
 * Who is asked about a forwarded invoice: the forwarder's own numbers with full
 * access, if they have any; otherwise every number with full access. Recording
 * a bill writes to Zoho Books, so "Expenses" numbers aren't asked.
 */
export async function billRecipients(orgId: string, forwarderUserId: string | null) {
  const rows = await db
    .select({ phone: whatsappLinks.phone, userId: whatsappLinks.userId })
    .from(whatsappLinks)
    .where(and(eq(whatsappLinks.orgId, orgId), eq(whatsappLinks.canInvoice, true)));
  const own = forwarderUserId ? rows.filter((r) => r.userId === forwarderUserId) : [];
  return (own.length ? own : rows).map((r) => r.phone);
}

/** Has this number messaged FinAI recently enough for a free-form reply? */
export async function inSessionWindow(phone: string, now = new Date()): Promise<boolean> {
  const [row] = await db
    .select({ id: whatsappInboundMessages.id })
    .from(whatsappInboundMessages)
    .where(
      and(
        eq(whatsappInboundMessages.fromNumber, normalizePhone(phone)),
        gt(whatsappInboundMessages.receivedAt, new Date(now.getTime() - SESSION_MS)),
      ),
    )
    .limit(1);
  return Boolean(row);
}

export type AlertChannel = "buttons" | "template";

/**
 * Ask one number about a forwarded invoice: the PDF and YES / NO buttons inside
 * the 24-hour window, the template outside it. Throws if WhatsApp refuses.
 */
export async function sendBillAlert(args: {
  to: string;
  approvalId: string;
  payload: BillPayload;
  file?: { data: Buffer; name: string; type: string } | null;
}): Promise<AlertChannel> {
  const to = normalizePhone(args.to);
  const template = process.env.WHATSAPP_BILL_TEMPLATE?.trim();

  if (template && !(await inSessionWindow(to))) {
    const ids = [BILL_APPROVE_PREFIX, BILL_REJECT_PREFIX].map((p) => `${p}${args.approvalId}`);
    await sendTemplateMessage({
      to,
      template,
      language: process.env.WHATSAPP_BILL_TEMPLATE_LANG?.trim() || "en",
      components: [
        {
          type: "body",
          parameters: billTemplateParams(args.payload).map((text) => ({ type: "text", text })),
        },
        ...ids.map((payload, index) => ({
          type: "button",
          sub_type: "quick_reply",
          index: String(index),
          parameters: [{ type: "payload", payload }],
        })),
      ],
    });
    return "template";
  }

  if (args.file?.type === "application/pdf") {
    // The PDF is a courtesy: the buttons matter, so a failed upload doesn't stop them.
    try {
      const mediaId = await uploadMedia(args.file.data, { filename: args.file.name });
      await sendDocument({
        to,
        mediaId,
        filename: args.file.name,
        caption: `Invoice from ${vendorLabel(args.payload.invoice)}`,
      });
    } catch (err) {
      console.error("[bills] couldn't send the invoice PDF on WhatsApp:", err);
    }
  }
  await sendApprovalButtons({
    to,
    body: billAlertText(args.payload),
    buttons: [
      { id: `${BILL_APPROVE_PREFIX}${args.approvalId}`, title: "Yes, add it" },
      { id: `${BILL_REJECT_PREFIX}${args.approvalId}`, title: "No" },
    ],
  });
  return "buttons";
}

/**
 * A plain message (a duplicate, or an invoice FinAI can't add by itself), sent
 * only inside the 24-hour window: it isn't worth a paid template. Returns
 * whether it was sent.
 */
export async function sendBillNote(to: string, text: string): Promise<boolean> {
  if (!(await inSessionWindow(to))) return false;
  try {
    await sendTextMessage({ to: normalizePhone(to), text });
    return true;
  } catch (err) {
    console.error("[bills] couldn't send a WhatsApp note:", err);
    return false;
  }
}
