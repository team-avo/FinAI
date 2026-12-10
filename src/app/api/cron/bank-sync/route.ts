import { NextResponse } from "next/server";
import { indiaDate } from "@/lib/bank/periods";
import { dailySyncRange, syncBankTransactions } from "@/lib/bank/sync";
import { db } from "@/lib/db/client";
import { zohoConnections } from "@/lib/db/schema";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Every morning at 9:00 AM India time (vercel.json), after Zoho's overnight
 * bank-feed fetch: copy each org's bank transactions from Zoho Books into
 * FinAI, so reports are ready when someone asks. One Zoho connection per org is
 * enough; teammates share it.
 */
export async function GET(req: Request) {
  const expected = process.env.CRON_SECRET;
  if (expected && req.headers.get("authorization") !== `Bearer ${expected}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!process.env.ZOHO_CLIENT_ID || !process.env.ZOHO_CLIENT_SECRET) {
    return NextResponse.json({ skipped: "Zoho OAuth app not configured" });
  }

  const connections = await db.select().from(zohoConnections);
  const byOrg = [...new Map(connections.map((c) => [c.orgId, c])).values()];
  const range = dailySyncRange(indiaDate());

  const results = [];
  for (const conn of byOrg) {
    try {
      results.push({ orgId: conn.orgId, ...(await syncBankTransactions(conn.orgId, conn, range)) });
    } catch (err) {
      console.error(`[bank-sync] ${conn.orgId} failed:`, err);
      results.push({ orgId: conn.orgId, error: String(err).slice(0, 300) });
    }
  }

  return NextResponse.json({
    ok: results.every((r) => !("error" in r)),
    range,
    results,
  });
}
