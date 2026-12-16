import { and, desc, eq } from "drizzle-orm";
import { indiaDate } from "@/lib/bank/periods";
import {
  describeStatement,
  fileSha256,
  readStatementFile,
  saveStatementUpload,
  statementFileKind,
} from "@/lib/bank/statement-upload";
import { db } from "@/lib/db/client";
import { aiConversations, aiMessages } from "@/lib/db/schema";
import { resolvePendingJournalByText } from "@/lib/journals/drafts";
import { isReadableImage, runWhatsAppAgent, type WhatsAppImage, type WhatsAppPdf } from "./agent";
import { downloadMedia, sendTextMessage } from "./client";
import {
  parseDecisionText,
  resolveInvoiceApprovalById,
  resolvePendingInvoiceByText,
} from "./invoice-approval";
import { parseJoinCode } from "./join-code";
import {
  hasWrittenInLastDay,
  type RedeemResult,
  redeemJoinCode,
  resolveSender,
} from "./sender-links";
import { transcribeAudio } from "./transcribe";

/**
 * Act on one incoming WhatsApp message and reply. The webhook calls this after
 * it has answered Meta, so it can take as long as Claude and Zoho need.
 *
 * FinAI's WhatsApp number is shared by every company, so the sender's number
 * decides whose books a message reaches (whatsapp_links). "JOIN <code>" links a
 * number; a number that isn't linked gets a short reply and nothing else.
 */

interface WhatsAppMedia {
  id?: string;
  mime_type?: string;
  caption?: string;
  /** Documents only: the file's name as sent. */
  filename?: string;
}

/** The parts of a Meta webhook message FinAI reads. */
export interface WhatsAppInbound {
  /** Meta's message id ("wamid.…"). */
  id: string;
  /** The sender's number, digits only. */
  from: string;
  type: string;
  text?: { body?: string };
  image?: WhatsAppMedia;
  document?: WhatsAppMedia;
  audio?: WhatsAppMedia;
  voice?: WhatsAppMedia;
  interactive?: { button_reply?: { id?: string } };
}

const BILL_PHOTO_PROMPT =
  "I'm sending a bill/receipt photo. Read it and record it as an expense: extract the vendor, date, base amount, GST (CGST/SGST/IGST), and — important for tax credit — the vendor's GSTIN and the invoice number. If the photo is unclear or a field is missing, ask me instead of guessing.";

const BILL_PDF_PROMPT =
  "I'm sending a bill/receipt as a PDF. Read it and record it as an expense: extract the vendor, date, base amount, GST (CGST/SGST/IGST), and — important for tax credit — the vendor's GSTIN and the invoice number. If anything is unclear or a field is missing, ask me instead of guessing.";

const reply = (to: string, text: string) => sendTextMessage({ to, text });

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || "https://finai-avo.vercel.app";

export function notLinkedText(): string {
  return [
    "Hi! This WhatsApp number isn't linked to FinAI, so I can't open any company's books from it.",
    "If your company uses FinAI, ask an owner to open Settings → Integrations → Connect WhatsApp and send you a join link, then send the JOIN message it fills in.",
    `To sign your company up, visit ${APP_URL}`,
  ].join("\n\n");
}

export function joinReplyText(result: RedeemResult): string {
  if (result.ok) {
    const extra = result.canInvoice
      ? " You can also draft Zoho invoices, add clients and check your bank P&L."
      : "";
    const lead = result.relinked
      ? `✅ This number's access to ${result.orgName} on FinAI is updated.`
      : `✅ You're connected to ${result.orgName} on FinAI.`;
    return `${lead} Send me a bill photo to record an expense, or ask about your invoices.${extra}`;
  }
  switch (result.reason) {
    case "expired":
      return "That join code has expired. Ask for a new one in FinAI under Settings → Integrations → Connect WhatsApp.";
    case "used":
      return "That join code has already been used. Each code works once, so ask for a new one in FinAI under Settings → Integrations.";
    case "linked_elsewhere":
      return `This number is already linked to ${result.orgName} on FinAI. A number can belong to one company at a time: remove it there in Settings → Integrations first.`;
    default:
      return "I don't recognise that join code. Check it, or ask for a new one in FinAI under Settings → Integrations → Connect WhatsApp.";
  }
}

export async function handleWhatsAppMessage(message: WhatsAppInbound): Promise<void> {
  try {
    await handle(message);
  } catch (err) {
    console.error("[whatsapp] couldn't handle a message:", err);
    try {
      await reply(
        message.from,
        "Sorry, something went wrong on my side. Please try again in a moment.",
      );
    } catch {
      // WhatsApp itself is failing; the error above is in the logs.
    }
  }
}

async function handle(message: WhatsAppInbound): Promise<void> {
  const { from, type } = message;

  // "JOIN <code>" from any number links it to the code's company.
  const joinCode = type === "text" ? parseJoinCode(message.text?.body ?? "") : null;
  if (joinCode) {
    await reply(from, joinReplyText(await redeemJoinCode(from, joinCode)));
    return;
  }

  // Everything else needs a linked number; an unknown one reaches no org or tool.
  const sender = await resolveSender(from);
  if (!sender) {
    if (!(await hasWrittenInLastDay(from, message.id))) await reply(from, notLinkedText());
    return;
  }
  const { orgId, canInvoice } = sender;

  // Approve / Reject buttons on an invoice resolve it directly, without the AI.
  if (type === "interactive") {
    const buttonId = message.interactive?.button_reply?.id ?? "";
    if (!buttonId.startsWith("inv_approve:") && !buttonId.startsWith("inv_reject:")) return;
    if (!canInvoice) {
      await reply(from, "You're not set up to approve invoices on this number.");
      return;
    }
    const action = buttonId.startsWith("inv_approve:") ? "approve" : "reject";
    const approvalId = buttonId.slice(buttonId.indexOf(":") + 1);
    await reply(from, await resolveInvoiceApprovalById({ orgId, approvalId, action, from }));
    return;
  }

  let userText = "";
  let modelText = "";
  let image: WhatsAppImage | undefined;
  let pdf: WhatsAppPdf | undefined;
  const doc = message.document;
  const fileKind =
    type === "document" && canInvoice
      ? statementFileKind(doc?.mime_type ?? "", doc?.filename)
      : null;

  if (type === "text") {
    userText = message.text?.body ?? "";
    modelText = userText;
  } else if (fileKind && doc?.id) {
    // A team member's PDF, Excel or CSV: a bank statement to import, or a bill PDF.
    const fileName = doc.filename?.trim() || (fileKind === "pdf" ? "statement.pdf" : "statement");
    const caption = doc.caption ?? "";
    await reply(
      from,
      fileKind === "pdf"
        ? "Reading the PDF. This can take up to a minute."
        : "Reading the statement…",
    );
    // Meta's media link expires after about 5 minutes, so fetch it now.
    const buffer = await downloadMedia(doc.id);
    const read = await readStatementFile(fileKind, buffer, indiaDate());
    if (read.ok === "bill") {
      pdf = { base64: buffer.toString("base64") };
      userText = caption ? `[Sent a bill PDF] ${caption}` : "[Sent a bill PDF]";
      modelText = caption ? `${BILL_PDF_PROMPT}\n\nMy note: ${caption}` : BILL_PDF_PROMPT;
    } else if (!read.ok) {
      await reply(from, read.reason);
      return;
    } else {
      const upload = await saveStatementUpload({
        orgId,
        sender: from,
        fileName,
        sha256: fileSha256(buffer),
        statement: read.statement,
      });
      userText = `[Sent a bank statement: ${fileName}]${caption ? ` ${caption}` : ""}`;
      modelText =
        `I'm sending a bank statement, ${fileName}. FinAI has read it: ${describeStatement(read.statement)}. ` +
        `Upload id: ${upload.id}. Import it into Zoho Books and give me the P&L for those dates.` +
        (caption ? `\n\nMy note: ${caption}` : "");
    }
  } else if (type === "image" || type === "document") {
    const media = type === "image" ? message.image : message.document;
    const mimeType = media?.mime_type ?? "";
    if (!media?.id || !isReadableImage(mimeType)) {
      await reply(
        from,
        canInvoice
          ? "I can read bill photos (JPG or PNG), bill PDFs, and bank statements (Excel, CSV or PDF). Please send one of those."
          : "Please send the bill as a photo (JPG or PNG) and I'll read it and record the expense.",
      );
      return;
    }
    // Meta's media link expires after about 5 minutes, so fetch it now.
    const buffer = await downloadMedia(media.id);
    image = { mediaType: mimeType, base64: buffer.toString("base64") };
    const caption = media.caption ?? "";
    userText = caption ? `[Sent a bill photo] ${caption}` : "[Sent a bill photo]";
    modelText = caption ? `${BILL_PHOTO_PROMPT}\n\nMy note: ${caption}` : BILL_PHOTO_PROMPT;
  } else if (type === "audio" || type === "voice") {
    const media = message.audio ?? message.voice;
    if (!media?.id) return;
    if (!process.env.GROQ_API_KEY) {
      await reply(from, "I can't listen to voice notes yet. Please type your message.");
      return;
    }
    const transcript = await transcribeAudio(
      await downloadMedia(media.id),
      media.mime_type ?? "audio/ogg",
    );
    if (!transcript) {
      await reply(from, "I couldn't make out that voice note. Could you type it or try again?");
      return;
    }
    userText = transcript;
    modelText = transcript;
  } else {
    return;
  }

  if (!userText.trim()) return;

  // A plain YES / NO answers the sender's pending journal entry or invoice, if
  // they have one.
  if (type === "text" && canInvoice) {
    const decision = parseDecisionText(userText);
    if (decision) {
      const journalAnswer = await resolvePendingJournalByText({
        orgId,
        from,
        action: decision,
      });
      if (journalAnswer) {
        await reply(from, journalAnswer);
        // Kept in the chat so FinAI knows later that the entry was posted.
        const conversationId = await conversationFor(sender, from);
        await db.insert(aiMessages).values([
          { conversationId, role: "user", content: userText },
          { conversationId, role: "assistant", content: journalAnswer },
        ]);
        return;
      }
      const answer = await resolvePendingInvoiceByText({ orgId, from, action: decision });
      if (answer) {
        await reply(from, answer);
        return;
      }
    }
  }

  const conversationId = await conversationFor(sender, from);

  // The latest 20 messages, oldest first. A follow-up answer (a GSTIN, an
  // address) only makes sense next to the question that asked for it.
  const history = (
    await db
      .select()
      .from(aiMessages)
      .where(eq(aiMessages.conversationId, conversationId))
      .orderBy(desc(aiMessages.createdAt))
      .limit(20)
  )
    .reverse()
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

  await db.insert(aiMessages).values({ conversationId, role: "user", content: userText });

  const answer = await runWhatsAppAgent({
    orgId,
    orgName: sender.orgName,
    userId: sender.userId,
    history,
    text: modelText,
    image,
    pdf,
    canInvoice,
    whatsappTo: from,
  });
  if (!answer.trim()) return;

  await reply(from, answer);
  await db.insert(aiMessages).values({ conversationId, role: "assistant", content: answer });
}

/** The sender's WhatsApp conversation with their company, started on their first message. */
async function conversationFor(
  sender: { orgId: string; userId: string | null },
  from: string,
): Promise<string> {
  const [existing] = await db
    .select()
    .from(aiConversations)
    .where(and(eq(aiConversations.orgId, sender.orgId), eq(aiConversations.contactHandle, from)))
    .limit(1);
  if (existing) return existing.id;
  const [created] = await db
    .insert(aiConversations)
    .values({
      orgId: sender.orgId,
      channel: "whatsapp",
      contactHandle: from,
      userId: sender.userId,
    })
    .returning();
  return created.id;
}
