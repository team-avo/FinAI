import { and, desc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { aiConversations, aiMessages } from "@/lib/db/schema";
import { resolvePendingJournalByText } from "@/lib/journals/drafts";
import { isReadableImage, runWhatsAppAgent, type WhatsAppImage } from "./agent";
import { downloadMedia, sendTextMessage } from "./client";
import {
  isInvoiceSender,
  parseDecisionText,
  resolveInvoiceApprovalById,
  resolvePendingInvoiceByText,
} from "./invoice-approval";
import { transcribeAudio } from "./transcribe";

/**
 * Act on one incoming WhatsApp message and reply. The webhook calls this after
 * it has answered Meta, so it can take as long as Claude and Zoho need.
 */

const ORG_ID = "advertout";

interface WhatsAppMedia {
  id?: string;
  mime_type?: string;
  caption?: string;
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

const reply = (to: string, text: string) => sendTextMessage({ to, text });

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
  const canInvoice = isInvoiceSender(from);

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
    await reply(from, await resolveInvoiceApprovalById({ approvalId, action, from }));
    return;
  }

  let userText = "";
  let modelText = "";
  let image: WhatsAppImage | undefined;

  if (type === "text") {
    userText = message.text?.body ?? "";
    modelText = userText;
  } else if (type === "image" || type === "document") {
    const media = type === "image" ? message.image : message.document;
    const mimeType = media?.mime_type ?? "";
    if (!media?.id || !isReadableImage(mimeType)) {
      await reply(
        from,
        "Please send the bill as a photo (JPG or PNG) and I'll read it and record the expense.",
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
        orgId: ORG_ID,
        from,
        action: decision,
      });
      if (journalAnswer) {
        await reply(from, journalAnswer);
        // Kept in the chat so FinAI knows later that the entry was posted.
        const conversationId = await conversationFor(from);
        await db.insert(aiMessages).values([
          { conversationId, role: "user", content: userText },
          { conversationId, role: "assistant", content: journalAnswer },
        ]);
        return;
      }
      const answer = await resolvePendingInvoiceByText({ from, action: decision });
      if (answer) {
        await reply(from, answer);
        return;
      }
    }
  }

  const conversationId = await conversationFor(from);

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
    orgId: ORG_ID,
    history,
    text: modelText,
    image,
    canInvoice,
    whatsappTo: from,
  });
  if (!answer.trim()) return;

  await reply(from, answer);
  await db.insert(aiMessages).values({ conversationId, role: "assistant", content: answer });
}

/** The sender's WhatsApp conversation, started on their first message. */
async function conversationFor(from: string): Promise<string> {
  const [existing] = await db
    .select()
    .from(aiConversations)
    .where(and(eq(aiConversations.orgId, ORG_ID), eq(aiConversations.contactHandle, from)))
    .limit(1);
  if (existing) return existing.id;
  const [created] = await db
    .insert(aiConversations)
    .values({ orgId: ORG_ID, channel: "whatsapp", contactHandle: from })
    .returning();
  return created.id;
}
