import { and, eq, gte, lte, max } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { type BankTransaction, bankTransactions } from "@/lib/db/schema";
import type { DateRange } from "./periods";

/**
 * Profit and loss from bank transactions: what actually came in and went out
 * of the bank (a cash view), grouped the way the client filed it in Zoho.
 */

export type BankTxForPnL = Pick<
  BankTransaction,
  "amount" | "direction" | "zohoStatus" | "transactionType" | "category" | "payee"
>;

export interface PnLLine {
  name: string;
  amount: number;
  count: number;
}

export interface BankPnL {
  moneyIn: number;
  moneyOut: number;
  /** moneyIn − moneyOut */
  net: number;
  /** Money in, by client (for client payments) or by what it was filed as. */
  inBySource: PnLLine[];
  /** Money out, by expense category. */
  outByCategory: PnLLine[];
  /** Not yet categorised in Zoho. Already in the totals; money out lists them as "Unsorted". */
  unsorted: { count: number; moneyIn: number; moneyOut: number };
  /** Moved between the business's own accounts, or put in / taken out by the owner. Not profit or loss. */
  notCounted: { count: number; amount: number };
  /** Transactions in the totals. */
  count: number;
}

export const UNSORTED = "Unsorted";

/** Transaction types that move money without making a profit or a loss. */
const NOT_PNL_TYPES = new Set([
  "transfer_fund",
  "card_payment",
  "owner_contribution",
  "owner_drawings",
]);

function lineName(t: BankTxForPnL): string {
  const type = t.transactionType ?? "";
  // Money in is listed by who paid, even before it's categorised: the bank
  // statement already names the payer.
  if (t.direction === "in" && t.payee && type !== "interest_income") return t.payee;
  if (t.zohoStatus === "uncategorized") return UNSORTED;
  if (type === "vendor_payment") return "Bills paid";
  if (type === "customer_payment") return "Client payments";
  return t.category || t.payee || "Other";
}

/** Adds up money in paise, so totals never drift by a fraction of a rupee. */
function toPaise(amount: string | number): number {
  return Math.round(Number(amount) * 100);
}

function sortedLines(map: Map<string, { paise: number; count: number }>): PnLLine[] {
  return [...map.entries()]
    .map(([name, v]) => ({ name, amount: v.paise / 100, count: v.count }))
    .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
}

export function computeBankPnL(transactions: BankTxForPnL[]): BankPnL {
  const inLines = new Map<string, { paise: number; count: number }>();
  const outLines = new Map<string, { paise: number; count: number }>();
  let inPaise = 0;
  let outPaise = 0;
  let count = 0;
  const unsorted = { count: 0, inPaise: 0, outPaise: 0 };
  const notCounted = { count: 0, paise: 0 };

  for (const t of transactions) {
    if (t.zohoStatus === "excluded") continue;
    const paise = toPaise(t.amount);
    if (NOT_PNL_TYPES.has(t.transactionType ?? "")) {
      notCounted.count++;
      notCounted.paise += paise;
      continue;
    }

    count++;
    const name = lineName(t);
    const lines = t.direction === "in" ? inLines : outLines;
    const line = lines.get(name) ?? { paise: 0, count: 0 };
    line.paise += paise;
    line.count++;
    lines.set(name, line);

    if (t.direction === "in") inPaise += paise;
    else outPaise += paise;

    if (t.zohoStatus === "uncategorized") {
      unsorted.count++;
      if (t.direction === "in") unsorted.inPaise += paise;
      else unsorted.outPaise += paise;
    }
  }

  return {
    moneyIn: inPaise / 100,
    moneyOut: outPaise / 100,
    net: (inPaise - outPaise) / 100,
    inBySource: sortedLines(inLines),
    outByCategory: sortedLines(outLines),
    unsorted: {
      count: unsorted.count,
      moneyIn: unsorted.inPaise / 100,
      moneyOut: unsorted.outPaise / 100,
    },
    notCounted: { count: notCounted.count, amount: notCounted.paise / 100 },
    count,
  };
}

/** The P&L for an org's bank transactions between two dates (inclusive). */
export async function getBankPnL(orgId: string, range: DateRange): Promise<BankPnL> {
  const rows = await db
    .select({
      amount: bankTransactions.amount,
      direction: bankTransactions.direction,
      zohoStatus: bankTransactions.zohoStatus,
      transactionType: bankTransactions.transactionType,
      category: bankTransactions.category,
      payee: bankTransactions.payee,
    })
    .from(bankTransactions)
    .where(
      and(
        eq(bankTransactions.orgId, orgId),
        gte(bankTransactions.date, range.from),
        lte(bankTransactions.date, range.to),
      ),
    );
  return computeBankPnL(rows);
}

/** Date of the newest bank transaction FinAI has for the org, if any. */
export async function latestBankTransactionDate(orgId: string): Promise<string | null> {
  const [row] = await db
    .select({ latest: max(bankTransactions.date) })
    .from(bankTransactions)
    .where(eq(bankTransactions.orgId, orgId));
  return row?.latest ?? null;
}
