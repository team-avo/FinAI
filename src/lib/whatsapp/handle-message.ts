import { and, desc, eq } from "drizzle-orm";
import { indiaDate } from "@/lib/bank/periods";
import { isEncryptedPdf, unlockPdf } from "@/lib/bank/statement-pdf";
import {
  describeStatement,
  dropLockedStatement,
  fileSha256,
  findLockedStatement,
  readStatementFile,
  type StatementFileKind,
  saveLockedStatement,
  saveStatementUpload,
  statementFileKind,
} from "@/lib/bank/statement-upload";
import { decideBill, findPendingBillForSender, resolveBillApprovalById } from "@/lib/bills/decide";
import { parseBillButton } from "@/lib/bills/payload";
import { db } from "@/lib/db/client";
import { aiConversations, aiMessages, type LockedStatementFile } from "@/lib/db/schema";
import { resolvePendingJournalByText } from "@/lib/journals/drafts";
import { sendSummaryNow } from "@/lib/summary/daily";
import { parseReviewId, reviewAction, startReview } from "@/lib/summary/review";
import { isReadableImage, runWhatsAppAgent, type WhatsAppImage, type WhatsAppPdf } from "./agent";
import { downloadMedia, sendTextMessage, showTyping } from "./client";
import {
  findPendingInvoiceForSender,
  parseDecisionText,
  resolveInvoiceApprovalById,
  resolveInvoiceRow,
} from "./invoice-approval";
import { parseJoinCode, parseTypedJoinCode } from "./join-code";
import {
  looksLikePassword,
  passwordCandidates,
  withoutPassword,
  withoutPasswordAttempts,
} from "./pdf-password";
import {
  hasWrittenInLastDay,
  type RedeemResult,
  redeemJoinCode,
  resolveSender,
} from "./sender-links";
import { handleSettings, parseSettingsId, parseSettingsText } from "./settings";
import { transcribeAudio } from "./transcribe";
import { welcomeText } from "./welcome";

/**
 * Act on one incoming WhatsApp message and reply. The webhook calls this after
 * it has answered Meta, so it can take as long as Claude and Zoho need.
 *
 * FinAI's WhatsApp number is shared by every company, so the sender's number
 * decides whose books a message reaches (whatsapp_links). A joining code links a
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
  interactive?: { button_reply?: { id?: string }; list_reply?: { id?: string } };
  /** A tapped quick reply on a template message (e.g. the forwarded-invoice alert). */
  button?: { payload?: string; text?: string };
}

const BILL_PHOTO_PROMPT =
  "I'm sending a bill/receipt photo. Read it and record it as an expense: extract the vendor, date, base amount, GST (CGST/SGST/IGST), and — important for tax credit — the vendor's GSTIN and the invoice number. If the photo is unclear or a field is missing, ask me instead of guessing.";

const BILL_PDF_PROMPT =
  "I'm sending a bill/receipt as a PDF. Read it and record it as an expense: extract the vendor, date, base amount, GST (CGST/SGST/IGST), and — important for tax credit — the vendor's GSTIN and the invoice number. If anything is unclear or a field is missing, ask me instead of guessing.";

const LOCKED_PDF =
  "This PDF is locked with a password. Reply with just the password and I'll open it. I only use it to open " +
  "this file: it isn't saved or shown to the AI, and you can delete your message afterwards. Send CANCEL to drop the file.";

const LOCKED_PDF_CAPTION =
  "This PDF is locked with a password, and nothing in your message opened it. Reply with just the password " +
  "and I'll open it. I only use it to open this file: it isn't saved or shown to the AI. Send CANCEL to drop the file.";

const WRONG_PASSWORD =
  "That password didn't open the PDF. Please check it and send it again, or send CANCEL to drop the file.";

const SEND_SHEET = "Please send the Excel or CSV download from net banking instead.";

const reply = (to: string, text: string) => sendTextMessage({ to, text });

/** What goes to the agent: the text kept in the chat history, and what Claude reads. */
interface AgentTurn {
  userText: string;
  modelText: string;
  pdf?: WhatsAppPdf;
}

/** Either a turn for the agent, or a reply that ends the message here. */
type Step = AgentTurn | { reply: string };

/**
 * Read a statement (or bill) file that's already unlocked, keep the statement
 * until it's imported, and say what to tell the agent.
 */
async function readStatement(args: {
  orgId: string;
  from: string;
  kind: StatementFileKind;
  file: Buffer;
  /** Of the file as it was sent, so sending it again is recognised. */
  sha256: string;
  fileName: string;
  caption: string;
}): Promise<Step> {
  const { from, fileName, caption } = args;
  const read = await readStatementFile(args.kind, args.file, indiaDate());
  if (read.ok === "locked") return { reply: `I couldn't open that PDF. ${SEND_SHEET}` };
  if (read.ok === "bill") {
    return {
      pdf: { base64: read.pdf.toString("base64") },
      userText: caption ? `[Sent a bill PDF] ${caption}` : "[Sent a bill PDF]",
      modelText: caption ? `${BILL_PDF_PROMPT}\n\nMy note: ${caption}` : BILL_PDF_PROMPT,
    };
  }
  if (!read.ok) return { reply: read.reason };

  const upload = await saveStatementUpload({
    orgId: args.orgId,
    sender: from,
    fileName,
    sha256: args.sha256,
    statement: read.statement,
  });
  return {
    userText: `[Sent a bank statement: ${fileName}]${caption ? ` ${caption}` : ""}`,
    modelText:
      `I'm sending a bank statement, ${fileName}. FinAI has read it: ${describeStatement(read.statement)}. ` +
      `Upload id: ${upload.id}. Import it into Zoho Books, suggest categories for its transactions, and give me ` +
      "the money in and out for those dates." +
      (caption ? `\n\nMy note: ${caption}` : ""),
  };
}

/**
 * Open a locked PDF with no password (some are only locked against printing),
 * or with a password written in the message sent with it.
 */
async function openWithCaption(
  file: Buffer,
  caption: string,
): Promise<{ pdf: Buffer; caption: string } | "locked" | "unreadable"> {
  const plain = await unlockPdf(file);
  if (plain.ok) return { pdf: plain.pdf, caption };
  if (plain.reason === "unreadable") return "unreadable";
  for (const candidate of passwordCandidates(caption)) {
    const opened = await unlockPdf(file, candidate);
    if (opened.ok) return { pdf: opened.pdf, caption: withoutPassword(caption, candidate) };
    if (opened.reason === "unreadable") return "unreadable";
  }
  return "locked";
}

/** A reply to "this PDF is locked": the password, or CANCEL. */
async function answerLockedPdf(
  from: string,
  locked: LockedStatementFile,
  text: string,
): Promise<Step> {
  if (/^\s*cancel\s*$/i.test(text)) {
    await dropLockedStatement(locked.id);
    return { reply: `OK, I've dropped ${locked.fileName}.` };
  }
  const opened = await unlockPdf(locked.file, text.trim());
  if (!opened.ok) {
    if (opened.reason !== "unreadable") return { reply: WRONG_PASSWORD };
    await dropLockedStatement(locked.id);
    return { reply: `I couldn't open that PDF. ${SEND_SHEET}` };
  }
  await dropLockedStatement(locked.id);
  await reply(from, "That opened it. Reading the statement now; this can take up to a minute.");
  const step = await readStatement({
    orgId: locked.orgId,
    from,
    kind: "pdf",
    file: opened.pdf,
    sha256: locked.fileSha256,
    fileName: locked.fileName,
    caption: locked.caption ?? "",
  });
  // The chat history records that a password was sent, never the password.
  return "reply" in step
    ? step
    : { ...step, userText: `[Sent the password for ${locked.fileName}] ${step.userText}` };
}

/** The id of a tapped reply button or list row, or a template quick reply's payload. */
function tappedId(message: WhatsAppInbound): string {
  if (message.type === "interactive") {
    return message.interactive?.button_reply?.id ?? message.interactive?.list_reply?.id ?? "";
  }
  if (message.type === "button") return message.button?.payload ?? "";
  return "";
}

/** Messages FinAI replies to. Reactions, stickers and the like get no reply. */
function willAnswer(message: WhatsAppInbound): boolean {
  switch (message.type) {
    case "text":
      return Boolean(message.text?.body?.trim());
    case "image":
    case "document":
    case "audio":
    case "voice":
      return true;
    case "interactive": {
      const id = tappedId(message);
      return (
        id.startsWith("inv_") ||
        parseBillButton(id) !== null ||
        parseSettingsId(id) !== null ||
        parseReviewId(id) !== null
      );
    }
    case "button": {
      // A quick reply on a template: YES / NO on a forwarded invoice, or Review now.
      const payload = message.button?.payload ?? "";
      return parseBillButton(payload) !== null || parseReviewId(payload) !== null;
    }
    default:
      return false;
  }
}

/** Typing indicators last 25 seconds at most, so long work renews them. */
const TYPING_REFRESH_MS = 20_000;

/**
 * Shows "typing…" in the sender's chat while FinAI works, renewed until the
 * work is done. Returns a function that stops renewing it. Never delays or
 * breaks the reply: a failure is only logged.
 */
function keepTyping(messageId: string): () => void {
  const warn = (err: unknown) =>
    console.warn(
      "[whatsapp] couldn't show typing:",
      err instanceof Error ? err.message : String(err),
    );
  const show = () => {
    try {
      showTyping(messageId).catch(warn);
    } catch (err) {
      warn(err);
    }
  };
  show();
  const timer = setInterval(show, TYPING_REFRESH_MS);
  return () => clearInterval(timer);
}

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || "https://finai-avo.vercel.app";

export function notLinkedText(): string {
  return [
    "Hi! This WhatsApp number isn't linked to FinAI, so I can't open any company's books from it.",
    "If your company uses FinAI, send your joining code here. An owner can create one in FinAI under Settings → Integrations → Connect WhatsApp.",
    `To sign your company up, visit ${APP_URL}`,
  ].join("\n\n");
}

export function joinReplyText(result: RedeemResult): string {
  if (result.ok) return welcomeText({ ...result, voiceNotes: Boolean(process.env.GROQ_API_KEY) });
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
  const stopTyping = message.id && willAnswer(message) ? keepTyping(message.id) : () => {};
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
  } finally {
    stopTyping();
  }
}

async function handle(message: WhatsAppInbound): Promise<void> {
  const { from, type } = message;

  // A joining code from any number links it to the code's company: the message
  // the join link fills in ("… My joining code is K7QW-2MHD."), or "JOIN <code>".
  const body = type === "text" ? (message.text?.body ?? "") : "";
  const joinCode = parseJoinCode(body);
  if (joinCode) {
    await reply(from, joinReplyText(await redeemJoinCode(from, joinCode)));
    return;
  }

  // Everything else needs a linked number; an unknown one reaches no org or tool.
  const sender = await resolveSender(from);
  if (!sender) {
    // Someone not linked yet may type just the code from the screen.
    const typed = parseTypedJoinCode(body);
    if (typed) {
      await reply(from, joinReplyText(await redeemJoinCode(from, typed)));
      return;
    }
    if (!(await hasWrittenInLastDay(from, message.id))) await reply(from, notLinkedText());
    return;
  }
  const { orgId, canInvoice } = sender;

  // YES / NO on a forwarded vendor invoice: a reply button, or a quick reply
  // on the template sent outside WhatsApp's 24-hour window.
  const tapped = tappedId(message);
  const billButton = parseBillButton(tapped);
  if (billButton) {
    if (!canInvoice) {
      await reply(from, "You're not set up to add bills to the books on this number.");
      return;
    }
    await reply(from, await resolveBillApprovalById({ orgId, from, ...billButton }));
    return;
  }

  // Review now on the daily summary (a button, or the template's quick reply),
  // and Approve / Reject / Skip on each item it shows.
  const review = parseReviewId(tapped);
  if (review) {
    if (!canInvoice) {
      await reply(from, "You're not set up to approve invoices or bills on this number.");
      return;
    }
    if ("start" in review) await startReview(orgId, from);
    else await reviewAction({ orgId, from, ...review });
    return;
  }
  if (type === "button") return;

  // SETTINGS: a tapped settings button or list row, or a typed settings line.
  const settings =
    parseSettingsId(tapped) ??
    (type === "text" ? parseSettingsText(message.text?.body ?? "") : null);
  if (settings) {
    if (settings.kind === "summary_now") {
      if (!canInvoice) {
        await reply(from, "Daily summaries go to numbers with full access.");
        return;
      }
      await sendSummaryNow(orgId, from);
      return;
    }
    await handleSettings({ orgId, userId: sender.userId ?? null, canInvoice }, from, settings);
    return;
  }

  // Approve / Reject buttons on an invoice resolve it directly, without the AI.
  if (type === "interactive") {
    const buttonId = tapped;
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
    const text = message.text?.body ?? "";
    // Waiting for the password to a locked PDF? A one-word reply is that
    // password (or CANCEL); it's used to open the file and goes no further.
    // (YES / NO still answer a pending invoice; CANCEL drops the waiting PDF.)
    const cancel = /^\s*cancel\s*$/i.test(text);
    const locked =
      canInvoice && looksLikePassword(text) && (cancel || !parseDecisionText(text))
        ? await findLockedStatement({ orgId, sender: from })
        : null;
    if (locked) {
      const step = await answerLockedPdf(from, locked, text);
      if ("reply" in step) {
        await reply(from, step.reply);
        return;
      }
      ({ userText, modelText, pdf } = step);
    } else {
      userText = text;
      modelText = text;
    }
  } else if (fileKind && doc?.id) {
    // A team member's PDF, Excel or CSV: a bank statement to import, or a bill PDF.
    const fileName = doc.filename?.trim() || (fileKind === "pdf" ? "statement.pdf" : "statement");
    let caption = doc.caption?.trim() ?? "";
    // Meta's media link expires after about 5 minutes, so fetch it now.
    const original = await downloadMedia(doc.id);
    let file = original;
    if (fileKind === "pdf" && isEncryptedPdf(original)) {
      const opened = await openWithCaption(original, caption);
      if (opened === "unreadable") {
        await reply(from, `I couldn't open that PDF. ${SEND_SHEET}`);
        return;
      }
      if (opened === "locked") {
        await saveLockedStatement({
          orgId,
          sender: from,
          fileName,
          file: original,
          caption: withoutPasswordAttempts(caption),
        });
        await reply(from, caption ? LOCKED_PDF_CAPTION : LOCKED_PDF);
        return;
      }
      ({ pdf: file, caption } = opened);
    }
    await reply(
      from,
      fileKind === "pdf"
        ? "Reading the PDF. This can take up to a minute."
        : "Reading the statement…",
    );
    const step = await readStatement({
      orgId,
      from,
      kind: fileKind,
      file,
      sha256: fileSha256(original),
      fileName,
      caption,
    });
    if ("reply" in step) {
      await reply(from, step.reply);
      return;
    }
    ({ userText, modelText, pdf } = step);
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

  // A plain YES / NO answers the newest thing waiting on this sender: a journal
  // entry they drafted, an invoice to send, or a forwarded vendor invoice.
  if (type === "text" && canInvoice) {
    const decision = parseDecisionText(userText);
    if (decision) {
      // Stands aside when an invoice or bill was put to this number after it.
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
      const [invoice, bill] = await Promise.all([
        findPendingInvoiceForSender(orgId, from),
        findPendingBillForSender(orgId, from),
      ]);
      const answer =
        bill && (!invoice || bill.createdAt > invoice.createdAt)
          ? await decideBill(bill, decision)
          : invoice
            ? await resolveInvoiceRow(invoice, decision)
            : null;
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
