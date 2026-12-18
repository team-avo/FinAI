import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, like } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { gmailConnections, inboundBillEmails, users } from "@/lib/db/schema";
import { googleConfigured } from "@/lib/gmail/google";
import { gmailPushTopic, revokeGmailConnection, scanGmailConnection } from "@/lib/gmail/scan";
import type { MemberRole } from "../context";
import { protectedProcedure, router } from "../init";
import { logActivity } from "./activity";

/**
 * Settings → Integrations → Find bills in Gmail. Each owner or accountant can
 * connect their own Gmail; FinAI then finds vendor invoices in it and asks on
 * WhatsApp, like a forwarded invoice.
 */

const canConnect = (role: MemberRole | null) => role === "owner" || role === "accountant";

/** A scan opens few emails; don't let the button run them back to back. */
const SCAN_COOLDOWN_MS = 30 * 1000;
/** Emails opened per button press, so the person isn't kept waiting. */
const MANUAL_MAX = 3;

async function myConnection(orgId: string, userId: string) {
  const [row] = await db
    .select()
    .from(gmailConnections)
    .where(and(eq(gmailConnections.orgId, orgId), eq(gmailConnections.userId, userId)))
    .limit(1);
  return row ?? null;
}

export const gmailRouter = router({
  status: protectedProcedure.query(async ({ ctx }) => {
    const [mine, team, found] = await Promise.all([
      myConnection(ctx.orgId, ctx.userId),
      db
        .select({
          email: gmailConnections.email,
          name: users.name,
          status: gmailConnections.status,
        })
        .from(gmailConnections)
        .innerJoin(users, eq(users.id, gmailConnections.userId))
        .where(eq(gmailConnections.orgId, ctx.orgId)),
      canConnect(ctx.role)
        ? db
            .select({
              id: inboundBillEmails.id,
              subject: inboundBillEmails.subject,
              status: inboundBillEmails.status,
              receivedAt: inboundBillEmails.receivedAt,
            })
            .from(inboundBillEmails)
            .where(
              and(
                eq(inboundBillEmails.orgId, ctx.orgId),
                like(inboundBillEmails.id, "gmail:%"),
                inArray(inboundBillEmails.status, [
                  "alerted",
                  "needs_manual",
                  "recorded",
                  "discarded",
                ]),
              ),
            )
            .orderBy(desc(inboundBillEmails.receivedAt))
            .limit(5)
        : Promise.resolve([]),
    ]);
    return {
      configured: googleConfigured(),
      instant: gmailPushTopic() !== null,
      canConnect: canConnect(ctx.role),
      mine: mine
        ? {
            email: mine.email,
            status: mine.status,
            connectedAt: mine.scanFrom,
            lastScanAt: mine.lastScanAt,
            lastError: mine.lastError,
          }
        : null,
      others: team.filter((t) => t.email !== mine?.email),
      found,
    };
  }),

  scanNow: protectedProcedure.mutation(async ({ ctx }) => {
    const conn = await myConnection(ctx.orgId, ctx.userId);
    if (!conn) throw new TRPCError({ code: "NOT_FOUND", message: "Connect your Gmail first." });
    if (conn.status !== "active") {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Google stopped this connection. Connect Gmail again.",
      });
    }
    if (conn.lastScanAt && Date.now() - conn.lastScanAt.getTime() < SCAN_COOLDOWN_MS) {
      return { checked: 0, found: 0, more: false, recent: true };
    }
    try {
      return { ...(await scanGmailConnection(conn, { max: MANUAL_MAX })), recent: false };
    } catch (err) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: `Couldn't check Gmail: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }),

  disconnect: protectedProcedure.mutation(async ({ ctx }) => {
    const conn = await myConnection(ctx.orgId, ctx.userId);
    if (!conn) return { ok: true };
    // Stop notices and withdraw the grant at Google; then forget the token.
    await revokeGmailConnection(conn).catch(() => {});
    await db.delete(gmailConnections).where(eq(gmailConnections.id, conn.id));
    logActivity({
      orgId: ctx.orgId,
      actor: `user:${ctx.userId}`,
      action: "gmail:disconnected",
      entityType: "gmail_connection",
      entityRef: conn.id,
      input: { email: conn.email },
    }).catch(() => {});
    return { ok: true };
  }),
});
