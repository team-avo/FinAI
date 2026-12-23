import { NextResponse } from "next/server";
import { runDailySummaries } from "@/lib/summary/daily";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Sends each WhatsApp number its daily summary once its chosen time has
 * passed (9:30 AM India time unless it picked another in SETTINGS). Safe to
 * call as often as a scheduler likes: a number gets one summary a day.
 *
 * vercel.json calls it once a day at 9:30 AM India time, which is all a Vercel
 * Hobby plan allows. Times later in the day need something calling it every 30
 * minutes: a Vercel Pro cron, or an outside scheduler sending the CRON_SECRET.
 */
export async function GET(req: Request) {
  const expected = process.env.CRON_SECRET;
  if (expected && req.headers.get("authorization") !== `Bearer ${expected}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const results = await runDailySummaries(new Date());
  return NextResponse.json({
    ok: results.every((r) => r.outcome !== "error"),
    results,
  });
}
