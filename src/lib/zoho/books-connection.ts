import type { ZohoConnection } from "@/lib/db/schema";
import { findConnectionForUserOrg } from "./auth";
import { ZohoApiError } from "./client";

/**
 * The Zoho Books connection the portal reads a business's books from, or null
 * to use FinAI's own records.
 *
 * The demo org always uses its curated local books: a stray Zoho test
 * connection (an empty sandbox org, say) must never blank out the seeded demo
 * data. Scoped to the demo org under the seed flag, so real businesses that
 * connect Zoho are unaffected.
 */
export async function booksConnection(
  userId: string | null | undefined,
  orgId: string,
): Promise<ZohoConnection | null> {
  const isDemoOrg = orgId === "advertout" && process.env.SEED_DEMO_DATA === "1";
  if (isDemoOrg) return null;
  return findConnectionForUserOrg(userId, orgId);
}

/** Zoho's answer for a record that isn't in the books (a wrong or deleted id). */
export function isZohoNotFound(err: unknown): boolean {
  if (!(err instanceof ZohoApiError)) return false;
  return err.status === 404 || (err.status === 400 && /exist/i.test(err.reason ?? ""));
}
