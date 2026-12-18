import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db/client";
import { gmailConnections } from "@/lib/db/schema";
import { googleConfigured } from "@/lib/gmail/google";
import { scanGmailSafely, startGmailWatch, watchesToRenew } from "@/lib/gmail/scan";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Stop starting new scans after this, so the run ends within maxDuration. */
const BUDGET_MS = 240 * 1000;

/**
 * Once a day (vercel.json): renew Gmail's new-email notices, which lapse after
 * 7 days, and scan every connected Gmail, in case a notice was missed or push
 * isn't set up.
 */
export async function GET(req: Request) {
  const expected = process.env.CRON_SECRET;
  if (expected && req.headers.get("authorization") !== `Bearer ${expected}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!googleConfigured()) return NextResponse.json({ skipped: "Google OAuth not configured" });

  const started = Date.now();
  let renewed = 0;
  for (const conn of await watchesToRenew()) {
    try {
      if (await startGmailWatch(conn)) renewed++;
    } catch (err) {
      console.error(`[cron/gmail] couldn't renew notices for ${conn.id}:`, err);
    }
  }

  const results = [];
  const active = await db
    .select()
    .from(gmailConnections)
    .where(eq(gmailConnections.status, "active"));
  for (const conn of active) {
    if (Date.now() - started > BUDGET_MS) break;
    results.push({ id: conn.id, ...(await scanGmailSafely(conn)) });
  }
  return NextResponse.json({ renewed, scanned: results.length, of: active.length, results });
}
