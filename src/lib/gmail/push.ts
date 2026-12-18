import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Gmail's new-email notices arrive from Google Pub/Sub as a push to
 * /api/gmail/push?token=<GMAIL_PUSH_TOKEN>. The token is set in the Pub/Sub
 * subscription's URL. A notice only makes FinAI look at that inbox sooner;
 * what it finds still comes from Gmail itself.
 */

const digest = (s: string) => createHash("sha256").update(s).digest();

export function pushTokenValid(given: string | null): boolean {
  const expected = process.env.GMAIL_PUSH_TOKEN;
  if (!expected || !given) return false;
  return timingSafeEqual(digest(given), digest(expected));
}

/** The Gmail address a Pub/Sub push is about, or null if it isn't a Gmail notice. */
export function pushEmailAddress(body: unknown): string | null {
  const data = (body as { message?: { data?: unknown } } | null)?.message?.data;
  if (typeof data !== "string") return null;
  try {
    const notice = JSON.parse(Buffer.from(data, "base64").toString("utf8")) as {
      emailAddress?: unknown;
    };
    return typeof notice.emailAddress === "string" ? notice.emailAddress.toLowerCase() : null;
  } catch {
    return null;
  }
}
