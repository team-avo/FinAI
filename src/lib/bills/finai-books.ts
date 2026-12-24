import { and, eq } from "drizzle-orm";
import { createJournalEntry, getAccountByCode, type JournalLineInput } from "@/lib/accounting/journal";
import { db } from "@/lib/db/client";
import { chartOfAccounts, journalEntries } from "@/lib/db/schema";
import { validGstin } from "./invoice";
import type { BillPayload } from "./payload";

/**
 * A forwarded vendor bill, approved, booked in pency.ai's own books: for a
 * company that keeps its books in TallyPrime (it goes into the next Tally
 * import file) or in pency.ai. Dr the expense and the GST input credit, Cr
 * Accounts Payable. GST from a vendor without a valid GSTIN can't be claimed,
 * so it's part of the cost, as it is when the bill goes to Zoho.
 */

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface FinAiBill {
  entryId: string;
  accountName: string;
  total: number;
  alreadyExisted: boolean;
}

/** The expense account the reader suggested, by name, else Miscellaneous, else any expense account. */
async function expenseAccountFor(
  orgId: string,
  suggested: string | null | undefined,
): Promise<{ id: string; name: string } | null> {
  const accounts = await db
    .select({ id: chartOfAccounts.id, code: chartOfAccounts.code, name: chartOfAccounts.name })
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.orgId, orgId), eq(chartOfAccounts.type, "expense")));
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const want = suggested ? key(suggested) : "";
  return (
    (want && accounts.find((a) => key(a.name) === want)) ||
    accounts.find((a) => a.code === "6920") ||
    accounts.find((a) => !accounts.some((b) => b.code !== a.code && b.code.startsWith(a.code))) ||
    null
  );
}

export async function recordBillInFinAiBooks(args: {
  orgId: string;
  /** The approval it came from; recording the same approval twice adds nothing. */
  approvalId: string;
  payload: BillPayload;
  billNumber: string;
}): Promise<FinAiBill> {
  const inv = args.payload.invoice;
  const [existing] = await db
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.orgId, args.orgId),
        eq(journalEntries.sourceType, "bill"),
        eq(journalEntries.sourceId, args.approvalId),
      ),
    )
    .limit(1);
  if (existing) {
    return { entryId: existing.id, accountName: "", total: inv.total ?? 0, alreadyExisted: true };
  }

  const [account, apId, cgstId, sgstId, igstId] = await Promise.all([
    expenseAccountFor(args.orgId, inv.expenseAccount),
    getAccountByCode(args.orgId, "2100"),
    getAccountByCode(args.orgId, "1510"),
    getAccountByCode(args.orgId, "1520"),
    getAccountByCode(args.orgId, "1530"),
  ]);
  if (!account) throw new Error("pency.ai's books have no expense account to put this bill in.");
  if (!apId) throw new Error("pency.ai's books have no Accounts Payable account (2100).");

  const claimable = Boolean(inv.vendorGstin && validGstin(inv.vendorGstin) && cgstId && sgstId && igstId);
  const gst = round2(inv.cgst + inv.sgst + inv.igst);
  // The taxable value: as printed, else from the lines, else what's left of the total.
  const taxable =
    inv.subtotal ??
    (inv.lines.length
      ? round2(inv.lines.reduce((s, l) => s + l.taxableAmount, 0))
      : round2((inv.total ?? 0) - gst - inv.cess - inv.roundOff));
  if (!(taxable > 0)) throw new Error("This bill has no amount pency.ai could book.");
  const cost = round2(taxable + inv.cess + inv.roundOff + (claimable ? 0 : gst));
  const vendor = inv.vendorName?.trim() || "Vendor";

  const lines: JournalLineInput[] = [
    { accountId: account.id, debit: cost, credit: 0, narration: inv.lines[0]?.description },
  ];
  if (claimable) {
    if (inv.cgst > 0) lines.push({ accountId: cgstId as string, debit: inv.cgst, credit: 0, narration: "CGST ITC" });
    if (inv.sgst > 0) lines.push({ accountId: sgstId as string, debit: inv.sgst, credit: 0, narration: "SGST ITC" });
    if (inv.igst > 0) lines.push({ accountId: igstId as string, debit: inv.igst, credit: 0, narration: "IGST ITC" });
  }
  const total = round2(lines.reduce((s, l) => s + l.debit, 0));
  lines.push({ accountId: apId, debit: 0, credit: total, narration: `AP — ${vendor}` });

  const entryId = await createJournalEntry({
    orgId: args.orgId,
    date: inv.invoiceDate ? new Date(`${inv.invoiceDate}T00:00:00+05:30`) : new Date(),
    sourceType: "bill",
    sourceId: args.approvalId,
    narration: `Bill ${args.billNumber} from ${vendor}`,
    lines,
  });
  return { entryId, accountName: account.name, total, alreadyExisted: false };
}
