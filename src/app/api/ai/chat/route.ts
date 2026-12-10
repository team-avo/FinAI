import type Anthropic from "@anthropic-ai/sdk";
import { createUIMessageStream, createUIMessageStreamResponse, type UIMessage } from "ai";
import { fromAiSdkTools, runFinAIAgent } from "@/lib/ai/claude";
import { buildSystemPrompt } from "@/lib/ai/prompts/system";
import { buildCreateZohoClient } from "@/lib/ai/tools/zoho-client";
import { buildDraftZohoInvoice } from "@/lib/ai/tools/zoho-invoice";
import { getSessionOrg } from "@/lib/auth/session-org";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  // Capture and queries must run against the signed-in user's own org.
  const sess = await getSessionOrg(req);
  if (!sess) {
    return Response.json(
      { error: "You're signed out. Sign in again to use chat." },
      { status: 401 },
    );
  }
  // Drafting is all this assistant does, and it writes to Zoho and the approval
  // queue — so read-only reviewers are refused before the model runs.
  if (sess.role === "viewer") {
    return Response.json(
      { error: "Your account has read-only (reviewer) access, so you can't create invoices." },
      { status: 403 },
    );
  }

  const { messages } = (await req.json()) as { messages: UIMessage[] };
  const history = toClaudeMessages(messages);
  if (!history.length) {
    return Response.json({ error: "Type a message to get started." }, { status: 400 });
  }

  // V1-only: the web assistant does exactly one thing — draft a Zoho Books
  // invoice for an existing client, which queues an approval that emails the
  // client on sign-off (reviewed/edited on the Approvals tab). No expense,
  // P&L, receivables or contacts tools are exposed. An org without a Zoho
  // connection gets a clear "connect Zoho first" message from the tool itself.
  const tools = {
    createZohoClient: buildCreateZohoClient({
      orgId: sess.orgId,
      userId: sess.userId,
      actor: "ai_web",
    }),
    draftZohoInvoice: buildDraftZohoInvoice({ orgId: sess.orgId, userId: sess.userId }),
  };

  const stream = createUIMessageStream({
    execute: async ({ writer }) => {
      const reply = await runFinAIAgent({
        system: buildSystemPrompt("AdvertOut", { zohoInvoicing: true, invoicingOnly: true }),
        messages: history,
        tools: fromAiSdkTools(tools),
      });
      const id = crypto.randomUUID();
      writer.write({ type: "text-start", id });
      writer.write({ type: "text-delta", id, delta: reply.text || "Done." });
      writer.write({ type: "text-end", id });
    },
  });
  return createUIMessageStreamResponse({ stream });
}

/**
 * The chat panel's history as Claude messages. Only the text is carried over:
 * each earlier turn's tool calls already ended in a reply that states what
 * happened, and a turn's own tool calls stay inside runFinAIAgent.
 */
function toClaudeMessages(messages: UIMessage[]): Anthropic.Beta.BetaMessageParam[] {
  const out: Anthropic.Beta.BetaMessageParam[] = [];
  for (const m of messages) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    const text = m.parts
      .filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text)
      .join("")
      .trim();
    if (text) out.push({ role: m.role, content: text });
  }
  // A conversation must start with the user.
  while (out[0]?.role === "assistant") out.shift();
  return out;
}
