import { google } from "@ai-sdk/google";
import { streamText } from "ai";
import { and, desc, eq } from "drizzle-orm";
import { type NextRequest, NextResponse } from "next/server";
import { buildSystemPrompt } from "@/lib/ai/prompts/system";
import { buildAgentToolsWhatsApp } from "@/lib/ai/tools/whatsapp";
import { db } from "@/lib/db/client";
import { aiConversations, aiMessages } from "@/lib/db/schema";
import { downloadMedia, sendTextMessage, verifyWebhookSignature } from "@/lib/whatsapp/client";
import {
  isInvoiceSender,
  parseDecisionText,
  resolveInvoiceApprovalById,
  resolvePendingInvoiceByText,
} from "@/lib/whatsapp/invoice-approval";
import { transcribeAudio } from "@/lib/whatsapp/transcribe";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const mode = req.nextUrl.searchParams.get("hub.mode");
  const token = req.nextUrl.searchParams.get("hub.verify_token");
  const challenge = req.nextUrl.searchParams.get("hub.challenge");

  if (mode === "subscribe" && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    return new Response(challenge ?? "OK");
  }

  return new Response("Forbidden", { status: 403 });
}

export async function POST(req: NextRequest) {
  const body = await req.text();
  const signature = req.headers.get("x-hub-signature-256") ?? "";

  if (process.env.NODE_ENV === "production" && !verifyWebhookSignature(body, signature)) {
    return new Response("Unauthorized", { status: 401 });
  }

  const payload = JSON.parse(body);

  try {
    const entry = payload?.entry?.[0];
    const change = entry?.changes?.[0];
    const message = change?.value?.messages?.[0];

    if (!message) {
      return NextResponse.json({ status: "ok" });
    }

    const from = message.from as string;
    const msgType = message.type as string;
    let userText = "";
    let imageDataUrl: string | null = null;

    // ── Interactive button taps: Approve / Reject on a pending invoice. These
    // resolve the approval directly and never reach the AI agent. ──
    if (msgType === "interactive") {
      const buttonId = (message.interactive?.button_reply?.id as string | undefined) ?? "";
      if (buttonId.startsWith("inv_approve:") || buttonId.startsWith("inv_reject:")) {
        if (!isInvoiceSender(from)) {
          await sendTextMessage({
            to: from,
            text: "You're not set up to approve invoices on this number.",
          });
          return NextResponse.json({ status: "ok" });
        }
        const action = buttonId.startsWith("inv_approve:") ? "approve" : "reject";
        const approvalId = buttonId.slice(buttonId.indexOf(":") + 1);
        const reply = await resolveInvoiceApprovalById({ approvalId, action, from });
        await sendTextMessage({ to: from, text: reply });
        return NextResponse.json({ status: "ok" });
      }
      // Any other interactive payload — nothing to act on.
      return NextResponse.json({ status: "ok" });
    }

    if (msgType === "text") {
      userText = message.text?.body ?? "";
    } else if (msgType === "image" || msgType === "document") {
      const media = msgType === "image" ? message.image : message.document;
      const mediaId = media?.id as string | undefined;
      const mimeType = (media?.mime_type as string | undefined) ?? "";
      const caption = (media?.caption as string | undefined) ?? "";

      // The vision path reads photos (JPG/PNG/WEBP). PDFs/other files aren't
      // parsed yet — ask for a photo rather than silently doing nothing.
      if (!mediaId || !mimeType.startsWith("image/")) {
        await sendTextMessage({
          to: from,
          text: "Please send the bill as a photo (JPG or PNG) and I'll read it and record the expense.",
        });
        return NextResponse.json({ status: "ok" });
      }

      try {
        // Fetch inside the ~5-minute media-URL window — never defer this.
        const buffer = await downloadMedia(mediaId);
        imageDataUrl = `data:${mimeType};base64,${buffer.toString("base64")}`;
        userText = caption ? `[Sent a bill photo] ${caption}` : "[Sent a bill photo]";
      } catch (err) {
        console.error("WhatsApp media download failed:", err);
        await sendTextMessage({
          to: from,
          text: "I couldn't download that image — please try sending it again.",
        });
        return NextResponse.json({ status: "ok" });
      }
    } else if (msgType === "audio" || msgType === "voice") {
      const media = message.audio ?? message.voice;
      const mediaId = media?.id as string | undefined;
      const mimeType = (media?.mime_type as string | undefined) ?? "audio/ogg";
      if (!mediaId) return NextResponse.json({ status: "ok" });

      try {
        // Download within the media-URL window, then transcribe (Hindi/Hinglish
        // auto-detected) and feed the text through the normal agent pipeline.
        const buffer = await downloadMedia(mediaId);
        const transcript = await transcribeAudio(buffer, mimeType);
        if (!transcript) {
          await sendTextMessage({
            to: from,
            text: "I couldn't make out that voice note — could you type it or try again?",
          });
          return NextResponse.json({ status: "ok" });
        }
        userText = transcript;
      } catch (err) {
        console.error("WhatsApp audio transcription failed:", err);
        await sendTextMessage({
          to: from,
          text: "I had trouble with that voice note — please try again or type it.",
        });
        return NextResponse.json({ status: "ok" });
      }
    } else {
      return NextResponse.json({ status: "ok" });
    }

    if (!userText.trim()) return NextResponse.json({ status: "ok" });

    // ── YES/NO text reply to a pending invoice (fallback for the buttons). Only
    // for allow-listed senders, and only if they actually have one pending —
    // otherwise the message falls through to the normal agent. ──
    if (msgType === "text" && isInvoiceSender(from)) {
      const decision = parseDecisionText(userText);
      if (decision) {
        const reply = await resolvePendingInvoiceByText({ from, action: decision });
        if (reply) {
          await sendTextMessage({ to: from, text: reply });
          return NextResponse.json({ status: "ok" });
        }
      }
    }

    const [existing] = await db
      .select()
      .from(aiConversations)
      .where(and(eq(aiConversations.orgId, "advertout"), eq(aiConversations.contactHandle, from)))
      .limit(1);

    let convId = existing?.id;
    if (!convId) {
      const [conv] = await db
        .insert(aiConversations)
        .values({ orgId: "advertout", channel: "whatsapp", contactHandle: from })
        .returning();
      convId = conv.id;
    }

    // The latest 20 messages, put back in order. Follow-up answers (a GSTIN,
    // an address) only make sense next to the question that asked for them.
    const recentMessages = (
      await db
        .select()
        .from(aiMessages)
        .where(eq(aiMessages.conversationId, convId))
        .orderBy(desc(aiMessages.createdAt))
        .limit(20)
    ).reverse();

    await db.insert(aiMessages).values({
      conversationId: convId,
      role: "user",
      content: userText,
    });

    const priorMessages = recentMessages.map((m) => ({
      role: m.role as "user" | "assistant",
      content: m.content,
    }));

    // When a photo was sent, carry it as an image part so the multimodal model
    // reads the bill and calls recordExpense directly (deterministic GST +
    // the ₹5,000 approval gate still apply downstream).
    const currentContent = imageDataUrl
      ? [
          {
            type: "text" as const,
            text: "I'm sending a bill/receipt photo. Read it and record it as an expense: extract the vendor, date, base amount, GST (CGST/SGST/IGST), and — important for tax credit — the vendor's GSTIN and the invoice number. If the photo is unclear or a field is missing, ask me instead of guessing.",
          },
          { type: "image" as const, image: imageDataUrl },
        ]
      : userText;

    const result = await streamText({
      model: google("gemini-3.8-flash"),
      system: buildSystemPrompt("AdvertOut", { zohoInvoicing: isInvoiceSender(from) }),
      messages: [...priorMessages, { role: "user", content: currentContent }],
      tools: buildAgentToolsWhatsApp("advertout", {
        whatsappTo: from,
        canInvoice: isInvoiceSender(from),
      }),
      temperature: 0.1,
    });

    let responseText = "";
    for await (const chunk of result.textStream) {
      responseText += chunk;
    }

    if (responseText.trim()) {
      await sendTextMessage({ to: from, text: responseText });
      await db.insert(aiMessages).values({
        conversationId: convId,
        role: "assistant",
        content: responseText,
      });
    }

    return NextResponse.json({ status: "ok" });
  } catch (error) {
    console.error("WhatsApp webhook error:", error);
    return NextResponse.json({ status: "error" }, { status: 500 });
  }
}
