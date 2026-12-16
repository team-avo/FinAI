import type Anthropic from "@anthropic-ai/sdk";
import { fromAiSdkTools, runFinAIAgent } from "@/lib/ai/claude";
import { buildSystemPrompt } from "@/lib/ai/prompts/system";
import { buildAgentToolsWhatsApp } from "@/lib/ai/tools/whatsapp";

/**
 * FinAI's WhatsApp assistant: the same Claude agent loop as the web chat, with
 * the WhatsApp tools and replies written for WhatsApp.
 */

export interface WhatsAppTurn {
  role: "user" | "assistant";
  content: string;
}

/** Image types Claude can read. */
export const READABLE_IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
export type ReadableImageType = (typeof READABLE_IMAGE_TYPES)[number];

export interface WhatsAppImage {
  mediaType: ReadableImageType;
  base64: string;
}

export function isReadableImage(mimeType: string): mimeType is ReadableImageType {
  return (READABLE_IMAGE_TYPES as readonly string[]).includes(mimeType);
}

/** Earlier messages as Claude takes them: text only, starting with the user. */
export function toClaudeHistory(turns: WhatsAppTurn[]): Anthropic.Beta.BetaMessageParam[] {
  const out: Anthropic.Beta.BetaMessageParam[] = turns
    .filter((t) => t.content.trim())
    .map((t) => ({ role: t.role, content: t.content }));
  while (out[0]?.role === "assistant") out.shift();
  return out;
}

/** A PDF sent on WhatsApp (a bill), as base64. */
export interface WhatsAppPdf {
  base64: string;
}

/** The new message, with the photo or PDF first when there is one. */
export function toClaudeContent(
  text: string,
  image?: WhatsAppImage,
  pdf?: WhatsAppPdf,
): string | Anthropic.Beta.BetaContentBlockParam[] {
  if (image) {
    return [
      {
        type: "image",
        source: { type: "base64", media_type: image.mediaType, data: image.base64 },
      },
      { type: "text", text },
    ];
  }
  if (pdf) {
    return [
      {
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data: pdf.base64 },
      },
      { type: "text", text },
    ];
  }
  return text;
}

export async function runWhatsAppAgent(args: {
  /** The org the sender's number is linked to; every tool works on its books. */
  orgId: string;
  /** That org's name, for the assistant's introduction. */
  orgName: string;
  /** The FinAI member behind the number, when known: their Zoho connection is preferred. */
  userId?: string | null;
  /** Earlier messages in this chat, oldest first. */
  history: WhatsAppTurn[];
  text: string;
  image?: WhatsAppImage;
  pdf?: WhatsAppPdf;
  /** Numbers linked with invoicing can add clients and draft invoices. */
  canInvoice: boolean;
  /** Where invoice PDFs and Approve/Reject buttons go. Leave out to send none. */
  whatsappTo?: string;
}): Promise<string> {
  const reply = await runFinAIAgent({
    system: buildSystemPrompt(args.orgName, {
      zohoInvoicing: args.canInvoice,
      bankPnL: args.canInvoice,
      journals: args.canInvoice,
      whatsapp: true,
    }),
    messages: [
      ...toClaudeHistory(args.history),
      { role: "user", content: toClaudeContent(args.text, args.image, args.pdf) },
    ],
    tools: fromAiSdkTools(
      buildAgentToolsWhatsApp(args.orgId, {
        whatsappTo: args.whatsappTo,
        userId: args.userId ?? undefined,
        canInvoice: args.canInvoice,
      }),
    ),
  });
  return reply.text;
}
