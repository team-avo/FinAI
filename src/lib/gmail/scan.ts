import { and, eq, inArray, isNull, lt, or } from "drizzle-orm";
import { htmlToText, parseAddress } from "@/lib/bills/email";
import { processBillEmail } from "@/lib/bills/inbound";
import { sendBillNote } from "@/lib/bills/notify";
import { db } from "@/lib/db/client";
import {
  type GmailConnection,
  gmailConnections,
  inboundBillEmails,
  whatsappLinks,
} from "@/lib/db/schema";
import { openSecret, sealSecret } from "@/lib/secret-box";
import {
  GmailAuthError,
  getGmailAttachment,
  getGmailMessage,
  refreshGmailAccessToken,
  revokeGoogleToken,
  searchGmail,
  stopWatchingGmail,
  watchGmail,
} from "./google";
import { gmailBillQuery, gmailInboundId, parseGmailMessage } from "./message";

/**
 * Find vendor invoices in connected Gmail inboxes.
 *
 * A scan searches for emails that look like bills (./message gmailBillQuery),
 * skips those already handled, and passes each new one to the same reader as
 * forwarded invoices (src/lib/bills/inbound.ts processBillEmail): Claude reads
 * it, and a real invoice gets a WhatsApp YES / NO. Emails that turn out not to
 * be invoices are dropped without a message, and their subject isn't kept.
 *
 * Scans run when Gmail notifies pency.ai of new email (/api/gmail/push), once a
 * day (/api/cron/gmail), and from Settings → Integrations → Scan now.
 */

const SEAL_PURPOSE = "gmail-refresh-token";
/** New emails opened per scan, so one scan fits in a function's time. */
const MAX_PER_SCAN = 5;
/** Statuses that mean an invoice was found: only those keep the subject. */
const FOUND = ["alerted", "needs_manual", "duplicate"];

export const sealRefreshToken = (token: string) => sealSecret(token, SEAL_PURPOSE);

/** The Pub/Sub topic Gmail notifies, or null when push isn't set up. */
export function gmailPushTopic(): string | null {
  return process.env.GMAIL_PUBSUB_TOPIC?.trim() || null;
}

async function markReconnect(conn: GmailConnection, why: string) {
  if (conn.status === "reconnect") return;
  await db
    .update(gmailConnections)
    .set({ status: "reconnect", lastError: why, updatedAt: new Date() })
    .where(eq(gmailConnections.id, conn.id));
  // Tell the person who connected it, on their own WhatsApp numbers only.
  const links = await db
    .select({ phone: whatsappLinks.phone })
    .from(whatsappLinks)
    .where(and(eq(whatsappLinks.orgId, conn.orgId), eq(whatsappLinks.userId, conn.userId)));
  for (const { phone } of links) {
    await sendBillNote(
      phone,
      `pency.ai can no longer read ${conn.email} for bills: Google stopped the connection. Connect Gmail again in pency.ai under Settings → Integrations.`,
    ).catch(() => {});
  }
}

/** A fresh access token, or a GmailAuthError (and the connection marked) if Google refuses. */
export async function gmailAccessToken(conn: GmailConnection): Promise<string> {
  try {
    return await refreshGmailAccessToken(openSecret(conn.refreshTokenSealed, SEAL_PURPOSE));
  } catch (err) {
    if (err instanceof GmailAuthError) await markReconnect(conn, err.message);
    throw err;
  }
}

/** Stop Gmail's notices and withdraw pency.ai's access at Google. Best effort. */
export async function revokeGmailConnection(conn: GmailConnection): Promise<void> {
  const refreshToken = openSecret(conn.refreshTokenSealed, SEAL_PURPOSE);
  try {
    await stopWatchingGmail(await refreshGmailAccessToken(refreshToken));
  } catch {}
  await revokeGoogleToken(refreshToken);
}

/** Ask Gmail to notify pency.ai of new email, when push is set up. Returns when it lapses. */
export async function startGmailWatch(
  conn: GmailConnection,
  accessToken?: string,
): Promise<Date | null> {
  const topic = gmailPushTopic();
  if (!topic) return null;
  const expires = await watchGmail(accessToken ?? (await gmailAccessToken(conn)), topic);
  await db
    .update(gmailConnections)
    .set({ watchExpiresAt: expires, updatedAt: new Date() })
    .where(eq(gmailConnections.id, conn.id));
  return expires;
}

export interface GmailScanResult {
  /** Emails that looked like bills and hadn't been handled. */
  checked: number;
  /** Of those, the ones that turned out to be invoices. */
  found: number;
  /** More were waiting than one scan opens; the next scan continues. */
  more: boolean;
}

export async function scanGmailConnection(
  conn: GmailConnection,
  { max = MAX_PER_SCAN }: { max?: number } = {},
): Promise<GmailScanResult> {
  if (conn.status !== "active") return { checked: 0, found: 0, more: false };
  const token = await gmailAccessToken(conn);
  const messageIds = await searchGmail(token, gmailBillQuery(conn.scanFrom), 25);

  const ids = new Map(messageIds.map((m) => [gmailInboundId(conn.id, m), m]));
  const seen = ids.size
    ? await db
        .select({ id: inboundBillEmails.id })
        .from(inboundBillEmails)
        .where(inArray(inboundBillEmails.id, [...ids.keys()]))
    : [];
  for (const { id } of seen) ids.delete(id);
  // Oldest first, so bills are asked about in the order they arrived.
  const fresh = [...ids].reverse();

  let checked = 0;
  let found = 0;
  for (const [id, messageId] of fresh.slice(0, max)) {
    // Claim it first: a push and the daily scan may run at once.
    const [claimed] = await db
      .insert(inboundBillEmails)
      .values({ id, orgId: conn.orgId, fromAddress: conn.email, status: "received" })
      .onConflictDoNothing()
      .returning({ id: inboundBillEmails.id });
    if (!claimed) continue;
    checked++;

    try {
      const msg = await getGmailMessage(token, messageId);
      if (Number(msg.internalDate ?? 0) < conn.scanFrom.getTime()) {
        await setStatus(id, "too_old", "Received before Gmail was connected");
        continue;
      }
      const parsed = parseGmailMessage(msg);
      const vendor = parseAddress(parsed.from);
      await processBillEmail({
        id,
        orgId: conn.orgId,
        source: "gmail",
        forwardedBy: conn.email,
        forwarderUserId: conn.userId,
        subject: parsed.subject,
        text: parsed.text ?? (parsed.html ? htmlToText(parsed.html) : ""),
        vendor,
        attachments: parsed.attachments.map((a) => ({
          filename: a.filename,
          contentType: a.contentType,
          size: a.size,
          disposition: a.disposition,
          load: async () =>
            a.data ??
            (a.attachmentId
              ? getGmailAttachment(token, messageId, a.attachmentId)
              : Buffer.alloc(0)),
        })),
      });
      // Keep the subject only for invoices, so other email stays unrecorded.
      const [row] = await db
        .update(inboundBillEmails)
        .set({ subject: parsed.subject.slice(0, 500) })
        .where(and(eq(inboundBillEmails.id, id), inArray(inboundBillEmails.status, FOUND)))
        .returning({ id: inboundBillEmails.id });
      if (row) found++;
    } catch (err) {
      console.error(`[gmail] couldn't handle a message for connection ${conn.id}:`, err);
      await setStatus(id, "failed", err instanceof Error ? err.message.slice(0, 500) : String(err));
    }
  }

  await db
    .update(gmailConnections)
    .set({ lastScanAt: new Date(), lastError: null, updatedAt: new Date() })
    .where(eq(gmailConnections.id, conn.id));
  return { checked, found, more: fresh.length > max };
}

async function setStatus(id: string, status: string, detail: string) {
  await db.update(inboundBillEmails).set({ status, detail }).where(eq(inboundBillEmails.id, id));
}

/** Scan one connection, recording (not throwing) what went wrong. */
export async function scanGmailSafely(conn: GmailConnection): Promise<GmailScanResult | null> {
  try {
    return await scanGmailConnection(conn);
  } catch (err) {
    console.error(`[gmail] scan failed for connection ${conn.id}:`, err);
    if (!(err instanceof GmailAuthError)) {
      await db
        .update(gmailConnections)
        .set({ lastError: err instanceof Error ? err.message.slice(0, 500) : String(err) })
        .where(eq(gmailConnections.id, conn.id))
        .catch(() => {});
    }
    return null;
  }
}

/** Active connections whose Gmail notifications lapse within two days (or never started). */
export function watchesToRenew(now = new Date()) {
  const soon = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
  return db
    .select()
    .from(gmailConnections)
    .where(
      and(
        eq(gmailConnections.status, "active"),
        or(isNull(gmailConnections.watchExpiresAt), lt(gmailConnections.watchExpiresAt, soon)),
      ),
    );
}
