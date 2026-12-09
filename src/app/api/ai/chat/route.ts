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
