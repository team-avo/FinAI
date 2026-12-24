import { after, type NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db/client";
import { whatsappInboundMessages } from "@/lib/db/schema";
import { markCodeUndelivered } from "@/lib/signup/codes";
import { verifyWebhookSignature } from "@/lib/whatsapp/client";
import { handleWhatsAppMessage, type WhatsAppInbound } from "@/lib/whatsapp/handle-message";

export const runtime = "nodejs";
// The reply is worked out after Meta has its answer (see POST), within this
// limit. Reading a PDF statement and importing it into Zoho can take minutes.
export const maxDuration = 300;

// Meta checks the webhook once, when it's set up in the Meta developer dashboard.
export async function GET(req: NextRequest) {
  const mode = req.nextUrl.searchParams.get("hub.mode");
  const token = req.nextUrl.searchParams.get("hub.verify_token");
  const challenge = req.nextUrl.searchParams.get("hub.challenge");

  if (mode === "subscribe" && token && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    return new Response(challenge ?? "OK");
  }
  return new Response("Forbidden", { status: 403 });
}

const ok = () => NextResponse.json({ status: "ok" });

export async function POST(req: NextRequest) {
  const body = await req.text();

  // Every message from Meta is signed with the app secret. Check it whenever the
  // secret is set (a tunnelled laptop is public too), and always in production.
  if (process.env.WHATSAPP_APP_SECRET || process.env.NODE_ENV === "production") {
    const signature = req.headers.get("x-hub-signature-256") ?? "";
    if (!verifyWebhookSignature(body, signature)) {
      return new Response("Unauthorized", { status: 401 });
    }
  }

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  // Delivery and read receipts arrive here too; they carry no message. A
  // failed one for a sign-up code tells the sign-up page the number has no WhatsApp.
  const value = (
    payload as {
      entry?: { changes?: { value?: { messages?: unknown[]; statuses?: unknown[] } }[] }[];
    }
  )?.entry?.[0]?.changes?.[0]?.value;
  for (const s of (value?.statuses ?? []) as {
    id?: string;
    status?: string;
    errors?: { code?: number }[];
  }[]) {
    if (s.status === "failed" && s.id) {
      await markCodeUndelivered(s.id, s.errors?.[0]?.code ?? null).catch(() => {});
    }
  }
  const message = value?.messages?.[0] as WhatsAppInbound | undefined;
  if (!message?.id || !message.from) return ok();

  // Meta sends a message again if it doesn't get a quick answer, and now and
  // then anyway. Claim its id first, so each message is acted on only once.
  const [claimed] = await db
    .insert(whatsappInboundMessages)
    .values({ id: message.id, fromNumber: message.from })
    .onConflictDoNothing()
    .returning({ id: whatsappInboundMessages.id });
  if (!claimed) return ok();

  // Answer Meta now. Drafting an invoice with Claude and Zoho can take longer
  // than Meta waits, and a late answer makes Meta send the message again.
  after(() => handleWhatsAppMessage(message));
  return ok();
}
