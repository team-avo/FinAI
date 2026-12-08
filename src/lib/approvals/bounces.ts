import { and, desc, eq, gte, inArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { approvalQueue, type ZohoConnection } from "@/lib/db/schema";
import { getFreshConnection } from "@/lib/zoho/auth";
import { listZohoInvoiceComments } from "@/lib/zoho/invoices";
import type { ZohoInvoiceComment } from "@/lib/zoho/types";
import type { InvoiceSendPayload } from "./execute";

/**
 * Spot approved invoices whose email bounced.
 *
 * Zoho accepts the email and reports success. If the client's address is wrong,
 * the bounce arrives about a minute later, and only as an entry in the invoice's
 * history ("Email bounced for invoice sent to …"). So FinAI reads the history of
 * recently sent invoices and flags any whose latest email bounced. The flag
 * clears once Zoho shows a later email that got through, such as a resend.
 */

/** How long after approval FinAI keeps looking. Hard bounces arrive within minutes. */
export const BOUNCE_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

const SENT_STATUSES = ["approved", "edited"] as const;
const EMAIL_ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const CHECKS_AT_ONCE = 5;

const isBounce = (c: ZohoInvoiceComment) => /bounce/i.test(c.operation_type ?? "");

/**
 * Did the invoice's latest email bounce? Returns the address that bounced, if
 * Zoho names it. A later email that didn't bounce (a resend) clears it.
 *
 * Relies on Zoho listing the history newest first. Its times are only to the
 * minute and its ids aren't in time order: on INV-000003 the bounce has a
 * smaller id than the email it bounced.
 */
export function latestBounce(history: ZohoInvoiceComment[]): { to: string | null } | null {
  const latest = history.find((c) => c.transaction_type === "email" || isBounce(c));
  if (!latest || !isBounce(latest)) return null;
  return { to: latest.description?.match(EMAIL_ADDRESS)?.[0] ?? null };
}

/** The invoice in Zoho Books, in the same region as the API (zohoapis.in → books.zoho.in). */
export function zohoInvoiceUrl(
  apiDomain: string | null | undefined,
  zohoOrgId: string,
  invoiceId: string,
): string {
  const region = apiDomain?.match(/zohoapis\.([a-z.]+)/)?.[1] ?? "in";
  return `https://books.zoho.${region}/app/${zohoOrgId}#/invoices/${invoiceId}`;
}

export interface BouncedInvoice {
  id: string;
  invoiceNumber: string;
  customerName: string | null;
  /** The address the email bounced from, when Zoho names it. */
  bouncedTo: string | null;
  zohoUrl: string | null;
}

type EmailBounce = NonNullable<InvoiceSendPayload["emailBounce"]>;

/**
 * Check recently approved invoices against Zoho, save what changed, and return
 * every invoice whose email has bounced. Invoices flagged earlier are always
 * rechecked, so a resend from Zoho clears them.
 */
export async function checkInvoiceBounces(
  orgId: string,
  now: Date = new Date(),
): Promise<BouncedInvoice[]> {
  const rows = await db
    .select()
    .from(approvalQueue)
    .where(
      and(
        eq(approvalQueue.orgId, orgId),
        eq(approvalQueue.type, "invoice_send"),
        inArray(approvalQueue.status, SENT_STATUSES),
        or(
          gte(approvalQueue.reviewedAt, new Date(now.getTime() - BOUNCE_WINDOW_MS)),
          sql`${approvalQueue.payload}->'emailBounce' is not null`,
        ),
      ),
    )
    .orderBy(desc(approvalQueue.reviewedAt))
    .limit(50);

  // One fresh connection per Zoho account. If it's gone (Zoho was reconnected),
  // its invoices keep whatever was saved last.
  const connections = new Map<string, Promise<ZohoConnection | null>>();
  const connectionFor = (id: string) => {
    let conn = connections.get(id);
    if (!conn) {
      conn = getFreshConnection(id).catch(() => null);
      connections.set(id, conn);
    }
    return conn;
  };

  const check = async (row: (typeof rows)[number]): Promise<BouncedInvoice | null> => {
    const payload = row.payload as InvoiceSendPayload | null;
    if (!payload?.zohoInvoiceId || !payload.zohoConnectionId) return null;

    const saved = payload.emailBounce ?? null;
    let bounce: EmailBounce | null = saved;
    const conn = await connectionFor(payload.zohoConnectionId);
    if (conn) {
      try {
        const found = latestBounce(await listZohoInvoiceComments(conn, payload.zohoInvoiceId));
        bounce = found ? { to: found.to, foundAt: saved?.foundAt ?? now.toISOString() } : null;
        if (!!bounce !== !!saved || bounce?.to !== saved?.to) {
          const { emailBounce: _previous, ...rest } = payload;
          await db
            .update(approvalQueue)
            .set({ payload: bounce ? { ...rest, emailBounce: bounce } : rest })
            .where(and(eq(approvalQueue.id, row.id), inArray(approvalQueue.status, SENT_STATUSES)));
        }
      } catch (err) {
        console.error(`[bounces] couldn't check ${payload.invoiceNumber} in Zoho:`, err);
      }
    }
    if (!bounce) return null;
    return {
      id: row.id,
      invoiceNumber: payload.invoiceNumber,
      customerName: payload.customerName ?? null,
      bouncedTo: bounce.to,
      zohoUrl: conn
        ? zohoInvoiceUrl(
            conn.apiDomain ?? process.env.ZOHO_API_DOMAIN,
            conn.zohoOrgId,
            payload.zohoInvoiceId,
          )
        : null,
    };
  };

  const bounced: BouncedInvoice[] = [];
  for (let i = 0; i < rows.length; i += CHECKS_AT_ONCE) {
    const results = await Promise.all(rows.slice(i, i + CHECKS_AT_ONCE).map(check));
    for (const r of results) if (r) bounced.push(r);
  }
  return bounced;
}
