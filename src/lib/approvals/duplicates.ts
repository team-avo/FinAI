import { format } from "date-fns";
import { formatINR } from "@/lib/utils";

/**
 * Spot an invoice someone already asked for, before drafting another.
 *
 * Several partners message the same FinAI, so two of them can ask for the same
 * invoice without knowing. The rules, as agreed on the 8 Dec planning call:
 *   - same client and same amount within 24 hours: ask;
 *   - same client and the same description at any time: ask, saying who asked
 *     first and when, even if the amount differs (it may be new work);
 *   - never ask about ordinary repeat billing, such as "SEO – November" and
 *     "SEO – December" for the same amount.
 * Pure, so every case is unit-tested.
 */

export interface InvoiceRequest {
  invoiceNumber: string;
  customerId: string;
  description: string;
  /** Amount before tax. */
  amount: number;
  status: string;
  requestedBy?: string | null;
  createdAt: Date;
}

export interface DuplicateMatch {
  previous: InvoiceRequest;
  reason: "same_amount_24h" | "same_description";
}

const DAY_MS = 24 * 60 * 60 * 1000;

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
// Words that say nothing about what is being billed.
const FILLER = new Set([
  "invoice",
  "for",
  "the",
  "of",
  "month",
  "a",
  "an",
  "and",
  "to",
  "in",
  "on",
  "bill",
]);

function words(description: string): Set<string> {
  const out = new Set<string>();
  for (const raw of description.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    const month = raw.length >= 3 ? MONTHS.find((m) => m.startsWith(raw)) : undefined;
    const word = month ?? raw;
    if (!FILLER.has(word)) out.add(word);
  }
  return out;
}

/** Do two descriptions name the same work, allowing for different wording? */
export function sameWork(a: string, b: string): boolean {
  const [x, y] = [words(a), words(b)];
  if (!x.size || !y.size) return false;

  // Different months are different invoices ("SEO – November" vs "SEO – December").
  const monthsX = [...x].filter((w) => MONTHS.includes(w));
  const monthsY = [...y].filter((w) => MONTHS.includes(w));
  if (monthsX.length && monthsY.length && !monthsX.some((m) => monthsY.includes(m))) return false;

  const shared = [...x].filter((w) => y.has(w)).length;
  const [small, large] = x.size <= y.size ? [x, y] : [y, x];
  const contained = small.size >= 2 && [...small].every((w) => large.has(w));
  return contained || shared / new Set([...x, ...y]).size >= 0.6;
}

export function findDuplicateInvoices(
  candidate: { customerId: string; description: string; amount: number },
  previous: InvoiceRequest[],
  now: Date = new Date(),
): DuplicateMatch[] {
  const matches: DuplicateMatch[] = [];
  for (const p of previous) {
    if (p.customerId !== candidate.customerId) continue;
    if (sameWork(p.description, candidate.description)) {
      matches.push({ previous: p, reason: "same_description" });
    } else if (
      Math.abs(p.amount - candidate.amount) < 0.5 &&
      now.getTime() - p.createdAt.getTime() < DAY_MS
    ) {
      matches.push({ previous: p, reason: "same_amount_24h" });
    }
  }
  return matches;
}

/** What the assistant tells the user, one line per earlier invoice. */
export function describeDuplicates(
  matches: DuplicateMatch[],
  candidate: { amount: number },
): string {
  const lines = matches.map(({ previous: p, reason }) => {
    const when = format(p.createdAt, "d MMM");
    // Older requests were saved before FinAI recorded who asked.
    const asked = p.requestedBy
      ? `${p.requestedBy} asked for "${p.description}" on ${when}`
      : `"${p.description}" was asked for on ${when}`;
    const amountNote =
      reason === "same_description" && Math.abs(p.amount - candidate.amount) >= 0.5
        ? `, for a different amount (${formatINR(p.amount)}), so this may be new work`
        : ` (${formatINR(p.amount)})`;
    const why =
      reason === "same_amount_24h"
        ? "same client and amount within the last 24 hours"
        : "same work for the same client";
    return `- ${asked}${amountNote}: ${p.invoiceNumber}, ${p.status}. Matched on: ${why}.`;
  });
  return lines.join("\n");
}
