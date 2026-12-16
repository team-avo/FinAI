import { and, eq, gte, lte, max } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { type BankTransaction, bankLineCategories, bankTransactions } from "@/lib/db/schema";
import { counterpartyKey } from "./counterparty";
import type { DateRange } from "./periods";

/**
 * Profit and loss from bank transactions: what actually came in and went out
 * of the bank (a cash view), grouped the way the client filed it in Zoho.
 */

export type BankTxForPnL = Pick<
  BankTransaction,
  "amount" | "direction" | "zohoStatus" | "transactionType" | "category" | "payee"
> & {
  /**
   * For a line still uncategorised in Zoho that the user said is a client's
   * payment, a supplier's bill or a refund (to see to there): who paid,
   * "Bills paid" or "Refunds".
   */
  label?: string | null;
  /** For listing lines to see to in Zoho. */
  date?: string;
  zohoAccountId?: string;
};

/** One client payment, supplier bill or refund left to see to in Zoho. */
export interface ToMatchLine {
  date: string | null;
  amount: number;
  direction: "in" | "out";
  name: string;
  accountId: string | null;
}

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
  /**
   * Client payments and supplier bills the user identified on WhatsApp, left
   * uncategorised in Zoho to be matched with their invoices and bills there.
   * In the totals, listed by name; not part of `unsorted`.
   */
  toMatch: { count: number; moneyIn: number; moneyOut: number; lines: ToMatchLine[] };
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
  if (t.zohoStatus === "uncategorized") return t.label || UNSORTED;
  if (type === "vendor_payment") return "Bills paid";
  if (type === "customer_payment") return "Client payments";
  return t.category || t.payee || "Other";
}

/** Adds up money in paise, so totals never drift by a fraction of a rupee. */
function toPaise(amount: string | number): number {
  return Math.round(Number(amount) * 100);
}

interface Line {
  name: string;
  paise: number;
  count: number;
}

/**
 * Adds a line under its name. Names that are the same party written two ways
 * ("Acme Labs", "ACME LABS PVT LTD") share one line, under the longer name.
 */
function addLine(lines: Map<string, Line>, name: string, paise: number) {
  const key = counterpartyKey(name) || name;
  const line = lines.get(key) ?? { name, paise: 0, count: 0 };
  if (name.length > line.name.length) line.name = name;
  line.paise += paise;
  line.count++;
  lines.set(key, line);
}

function sortedLines(map: Map<string, Line>): PnLLine[] {
  return [...map.values()]
    .map((v) => ({ name: v.name, amount: v.paise / 100, count: v.count }))
    .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
}

export function computeBankPnL(transactions: BankTxForPnL[]): BankPnL {
  const inLines = new Map<string, Line>();
  const outLines = new Map<string, Line>();
  let inPaise = 0;
  let outPaise = 0;
  let count = 0;
  const unsorted = { count: 0, inPaise: 0, outPaise: 0 };
  const toMatch = { count: 0, inPaise: 0, outPaise: 0 };
  const toMatchLines: ToMatchLine[] = [];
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
    addLine(t.direction === "in" ? inLines : outLines, lineName(t), paise);

    if (t.direction === "in") inPaise += paise;
    else outPaise += paise;

    if (t.zohoStatus === "uncategorized") {
      const bucket = t.label ? toMatch : unsorted;
      bucket.count++;
      if (t.direction === "in") bucket.inPaise += paise;
      else bucket.outPaise += paise;
      if (t.label) {
        toMatchLines.push({
          date: t.date ?? null,
          amount: paise / 100,
          direction: t.direction as "in" | "out",
          name: t.label,
          accountId: t.zohoAccountId ?? null,
        });
      }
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
    toMatch: {
      count: toMatch.count,
      moneyIn: toMatch.inPaise / 100,
      moneyOut: toMatch.outPaise / 100,
      lines: toMatchLines.sort(
        (a, b) => (a.date ?? "").localeCompare(b.date ?? "") || b.amount - a.amount,
      ),
    },
    notCounted: { count: notCounted.count, amount: notCounted.paise / 100 },
    count,
  };
}

/**
 * The P&L for an org's bank transactions between two dates (inclusive), for
 * every account or only the one asked for.
 */
export async function getBankPnL(
  orgId: string,
  range: DateRange,
  accountId?: string,
): Promise<BankPnL> {
  const rows = await db
    .select({
      date: bankTransactions.date,
      zohoAccountId: bankTransactions.zohoAccountId,
      amount: bankTransactions.amount,
      direction: bankTransactions.direction,
      zohoStatus: bankTransactions.zohoStatus,
      transactionType: bankTransactions.transactionType,
      category: bankTransactions.category,
      payee: bankTransactions.payee,
      leftKind: bankLineCategories.kind,
      leftCounterparty: bankLineCategories.counterparty,
    })
    .from(bankTransactions)
    .leftJoin(
      bankLineCategories,
      and(
        eq(bankLineCategories.orgId, bankTransactions.orgId),
        eq(bankLineCategories.zohoTransactionId, bankTransactions.zohoTransactionId),
        eq(bankLineCategories.status, "left"),
      ),
    )
    .where(
      and(
        eq(bankTransactions.orgId, orgId),
        gte(bankTransactions.date, range.from),
        lte(bankTransactions.date, range.to),
        accountId ? eq(bankTransactions.zohoAccountId, accountId) : undefined,
      ),
    );
  return computeBankPnL(
    rows.map(({ leftKind, leftCounterparty, ...t }) => ({
      ...t,
      label:
        leftKind === "supplier_payment"
          ? "Bills paid"
          : leftKind === "refund"
            ? "Refunds"
            : leftKind
              ? leftCounterparty
              : null,
    })),
  );
}

/** Date of the newest bank transaction FinAI has for the org, if any. */
export async function latestBankTransactionDate(orgId: string): Promise<string | null> {
  const [row] = await db
    .select({ latest: max(bankTransactions.date) })
    .from(bankTransactions)
    .where(eq(bankTransactions.orgId, orgId));
  return row?.latest ?? null;
}
