import { groq } from "@ai-sdk/groq";
import { convertToModelMessages, stepCountIs, streamText } from "ai";
import { buildSystemPrompt } from "@/lib/ai/prompts/system";
import { buildDraftZohoInvoice } from "@/lib/ai/tools/zoho-invoice";
import { getSessionOrg } from "@/lib/auth/session-org";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  // Capture and queries must run against the signed-in user's own org.
  const sess = await getSessionOrg(req);
  if (!sess) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }

  const { messages } = await req.json();
  const modelMessages = await convertToModelMessages(messages);

  // V1-only: the web assistant does exactly one thing — draft a Zoho Books
  // invoice for an existing client, which queues an approval that emails the
  // client on sign-off (reviewed/edited on the Approvals tab). No expense,
  // P&L, receivables or contacts tools are exposed. An org without a Zoho
  // connection gets a clear "connect Zoho first" message from the tool itself.
  const tools = {
    draftZohoInvoice: buildDraftZohoInvoice({ orgId: sess.orgId, userId: sess.userId }),
  };

  const result = streamText({
    model: groq("openai/gpt-oss-120b"),
    system: buildSystemPrompt("AdvertOut", { zohoInvoicing: true, invoicingOnly: true }),
    messages: modelMessages,
    tools,
    temperature: 0.1,
    stopWhen: stepCountIs(5),
  });

  return result.toUIMessageStreamResponse();
}
