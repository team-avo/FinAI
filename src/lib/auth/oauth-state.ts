import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * The signed `state` of an OAuth sign-in (Gmail): it proves the callback
 * follows a sign-in FinAI started, for this user and company, in the last
 * 10 minutes.
 */

const MAX_AGE_MS = 10 * 60 * 1000;

function sign(payload: string, purpose: string) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET must be set for OAuth sign-in.");
  return createHmac("sha256", secret).update(`${purpose}:${payload}`).digest("base64url");
}

export function createOAuthState(
  ids: { userId: string; orgId: string },
  purpose: string,
  now = Date.now(),
): string {
  const payload = Buffer.from(
    JSON.stringify({ ...ids, nonce: randomBytes(12).toString("hex"), ts: now }),
  ).toString("base64url");
  return `${payload}.${sign(payload, purpose)}`;
}

export function readOAuthState(
  state: string,
  purpose: string,
  now = Date.now(),
): { userId: string; orgId: string } | null {
  const dot = state.lastIndexOf(".");
  if (dot < 1) return null;
  const payload = state.slice(0, dot);
  const sig = Buffer.from(state.slice(dot + 1));
  const expected = Buffer.from(sign(payload, purpose));
  if (sig.length !== expected.length || !timingSafeEqual(sig, expected)) return null;
  try {
    const d = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (typeof d.userId !== "string" || typeof d.orgId !== "string") return null;
    if (typeof d.ts !== "number" || now - d.ts > MAX_AGE_MS || d.ts > now + 60_000) return null;
    return { userId: d.userId, orgId: d.orgId };
  } catch {
    return null;
  }
}
