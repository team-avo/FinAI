import { type NextRequest, NextResponse } from "next/server";
import { runWhatsAppAgent } from "@/lib/whatsapp/agent";
import { resolveSender } from "@/lib/whatsapp/sender-links";

export const runtime = "nodejs";
export const maxDuration = 120;

// Dev-only: ask the WhatsApp assistant something without going through Meta.
// Nothing is sent on WhatsApp. Only available when WHATSAPP_DRY_RUN=1 is set.
// `phone` must be linked to an org (Settings → Integrations → Connect WhatsApp),
// exactly as on the real webhook.
export async function POST(req: NextRequest) {
  if (process.env.WHATSAPP_DRY_RUN !== "1" || process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "Not available" }, { status: 404 });
  }

  const { message, phone = "+919999999999" } = (await req.json()) as {
    message: string;
    phone?: string;
  };

  if (!message?.trim()) {
    return NextResponse.json({ error: "message is required" }, { status: 400 });
  }

  const sender = await resolveSender(phone);
  if (!sender) {
    return NextResponse.json({ error: "That number isn't linked to an org" }, { status: 404 });
  }

  const response = await runWhatsAppAgent({
    orgId: sender.orgId,
    orgName: sender.orgName,
    userId: sender.userId,
    history: [],
    text: message,
    canInvoice: sender.canInvoice,
  });

  return NextResponse.json({ from: phone, message, response });
}
