import { after, type NextRequest, NextResponse } from "next/server";
import { handleInboundBillEmail } from "@/lib/bills/inbound";
import { db } from "@/lib/db/client";
import { inboundBillEmails } from "@/lib/db/schema";
import { type ReceivedEmailEvent, verifyInboundWebhook } from "@/lib/email/inbound";

export const runtime = "nodejs";
// Reading the invoice with Claude (up to three attachments) happens after
// Resend has its answer, within this limit. bank-sync already runs at 300.
export const maxDuration = 300;

const ok = () => NextResponse.json({ status: "ok" });

/**
 * Resend's `email.received` webhook: a vendor invoice forwarded to a company's
 * bills address (src/lib/bills/inbound.ts).
 */
export async function POST(req: NextRequest) {
  const body = await req.text();

  // Every delivery is signed with the webhook's secret (Svix). Unsigned or
  // wrongly signed requests are refused, and so is everything when the secret
  // isn't set.
  const event = verifyInboundWebhook(body, {
    id: req.headers.get("svix-id"),
    timestamp: req.headers.get("svix-timestamp"),
    signature: req.headers.get("svix-signature"),
  });
  if (!event) return new Response("Unauthorized", { status: 401 });
  if (event.type !== "email.received") return ok();

  const data = event.data as ReceivedEmailEvent;
  if (!data?.email_id || !data.from) return ok();

  // Resend retries a webhook that isn't answered quickly. Claim the email's id
  // first, so each email is acted on only once.
  const [claimed] = await db
    .insert(inboundBillEmails)
    .values({
      id: data.email_id,
      fromAddress: data.from.slice(0, 320),
      subject: data.subject ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: inboundBillEmails.id });
  if (!claimed) return ok();

  after(() => handleInboundBillEmail(data));
  return ok();
}
