import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { organizations, type ZohoConnection } from "@/lib/db/schema";
import { findConnectionForUserOrg } from "@/lib/zoho/auth";

/**
 * Where a company keeps its books, and the one place pency.ai decides whether
 * Zoho Books is used for it. Everything that reads or writes a company's books
 * in Zoho goes through `zohoBooks`, so a company that keeps its books in
 * TallyPrime or in pency.ai never has anything added to Zoho, even if someone
 * connected Zoho at some point.
 */

export const BOOKS_SYSTEMS = ["zoho", "tally", "finai"] as const;
export type BooksSystem = (typeof BOOKS_SYSTEMS)[number];

export const BOOKS_LABEL: Record<BooksSystem, string> = {
  zoho: "Zoho Books",
  tally: "TallyPrime",
  finai: "pency.ai",
};

export function isBooksSystem(v: unknown): v is BooksSystem {
  return typeof v === "string" && (BOOKS_SYSTEMS as readonly string[]).includes(v);
}

/** The company's own choice, or null when it hasn't chosen. */
export async function getBooksSystem(orgId: string): Promise<BooksSystem | null> {
  const [org] = await db
    .select({ booksSystem: organizations.booksSystem })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  return isBooksSystem(org?.booksSystem) ? org.booksSystem : null;
}

/** The demo company always shows its seeded pency.ai books, whatever is connected. */
function isDemoOrg(orgId: string): boolean {
  return orgId === "advertout" && process.env.SEED_DEMO_DATA === "1";
}

/**
 * The Zoho Books connection to read and write this company's books through,
 * or null when its books aren't in Zoho: it keeps them in TallyPrime or pency.ai,
 * nobody has connected Zoho, or it's the demo company. `userId` prefers that
 * member's own connection.
 */
export async function zohoBooks(
  userId: string | null | undefined,
  orgId: string,
): Promise<ZohoConnection | null> {
  if (isDemoOrg(orgId)) return null;
  const conn = await findConnectionForUserOrg(userId, orgId);
  if (!conn) return null;
  const system = await getBooksSystem(orgId);
  return system === "tally" || system === "finai" ? null : conn;
}

/** Where the company's books are now: its choice, or what it falls back to. */
export async function effectiveBooks(
  orgId: string,
  userId?: string | null,
): Promise<{ system: BooksSystem; chosen: BooksSystem | null; zohoConnected: boolean }> {
  const [chosen, conn] = await Promise.all([
    getBooksSystem(orgId),
    isDemoOrg(orgId) ? null : findConnectionForUserOrg(userId, orgId),
  ]);
  const system: BooksSystem = chosen === "tally" || chosen === "finai" ? chosen : conn ? "zoho" : chosen ?? "finai";
  return { system, chosen, zohoConnected: Boolean(conn) };
}

/** What to tell someone asking for something only Zoho Books can do, when Zoho isn't in use. */
export function notInZohoMessage(system: BooksSystem | null): string {
  if (system === "tally") {
    return "This company keeps its books in TallyPrime, not Zoho Books, so pency.ai can't do this for it. An owner can change where the books are kept in Settings → Integrations.";
  }
  if (system === "finai") {
    return "This company keeps its books in pency.ai, not Zoho Books, so pency.ai can't do this for it. An owner can change where the books are kept in Settings → Integrations.";
  }
  return "No Zoho Books connection for this business yet. Connect Zoho in Settings → Integrations first, then try again.";
}

/** The same, looked up for the company. */
export async function notInZohoBooks(orgId: string): Promise<string> {
  return notInZohoMessage(await getBooksSystem(orgId));
}
