import { type NextRequest, NextResponse } from "next/server";
import { runWhatsAppAgent } from "@/lib/whatsapp/agent";
import { isInvoiceSender } from "@/lib/whatsapp/invoice-sender";

export const runtime = "nodejs";
export const maxDuration = 120;

// Dev-only: ask the WhatsApp assistant something without going through Meta.
// Nothing is sent on WhatsApp. Only available when WHATSAPP_DRY_RUN=1 is set.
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

  const response = await runWhatsAppAgent({
    orgId: "advertout",
    history: [],
    text: message,
    canInvoice: isInvoiceSender(phone),
  });

  return NextResponse.json({ from: phone, message, response });
}
