import { and, eq } from "drizzle-orm";
import { after, type NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db/client";
import { gmailConnections } from "@/lib/db/schema";
import { pushEmailAddress, pushTokenValid } from "@/lib/gmail/push";
import { scanGmailSafely } from "@/lib/gmail/scan";

export const runtime = "nodejs";
// Reading a few invoices with Claude happens after Pub/Sub has its answer.
export const maxDuration = 300;

/**
 * Gmail → Pub/Sub → here, when a connected inbox gets new email. Answers at
 * once (Pub/Sub retries slow answers), then scans that inbox for bills.
 */
export async function POST(req: NextRequest) {
  if (!pushTokenValid(req.nextUrl.searchParams.get("token"))) {
    return new Response("Unauthorized", { status: 401 });
  }
  const email = pushEmailAddress(await req.json().catch(() => null));
  if (!email) return NextResponse.json({ status: "ignored" });

  const connections = await db
    .select()
    .from(gmailConnections)
    .where(and(eq(gmailConnections.email, email), eq(gmailConnections.status, "active")));
  if (connections.length) {
    after(async () => {
      for (const conn of connections) await scanGmailSafely(conn);
    });
  }
  return NextResponse.json({ status: "ok" });
}
