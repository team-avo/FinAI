import type { BankBalance } from "@/lib/db/schema";
import { formatDay, type ResolvedPeriod } from "./periods";
import type { BankPnL, PnLLine } from "./pnl";

/**
 * The P&L as text for the assistant to relay. It carries every figure and the
 * caveats (unsorted transactions, how fresh the data is), so the reply never
 * has to guess.
 */

const MAX_LINES = 8;
const MAX_TO_MATCH = 10;

/** ₹1,20,000 for whole rupees, ₹1,20,000.50 otherwise. */
export function rupees(n: number): string {
  const whole = Number.isInteger(Math.round(n * 100) / 100);
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(n);
}

function signed(n: number): string {
  if (n === 0) return rupees(0);
  return n > 0 ? `+${rupees(n)}` : `−${rupees(-n)}`;
}

function lines(items: PnLLine[]): string[] {
  const shown = items
    .slice(0, MAX_LINES)
    .map((l) => `- ${l.name}: ${rupees(l.amount)} (${l.count})`);
  const rest = items.slice(MAX_LINES);
  if (rest.length) {
    const total = rest.reduce((s, l) => s + l.amount, 0);
    const count = rest.reduce((s, l) => s + l.count, 0);
    shown.push(`- ${rest.length} more: ${rupees(total)} (${count})`);
  }
  return shown;
}

const syncedAtFormat = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "Asia/Kolkata",
});

export function formatBankPnLReport(args: {
  period: ResolvedPeriod;
  pnl: BankPnL;
  previous?: BankPnL;
  balances: BankBalance[];
  syncedAt: Date | null;
  latestTransaction: string | null;
  /** Set when Zoho couldn't be reached and older data was used. */
  staleReason?: string;
  /** Set when the P&L covers one account only. */
  account?: { id: string; name: string };
}): string {
  const { period, pnl, previous, account } = args;
  const out: string[] = [
    "Profit and loss from bank transactions (cash basis: money that actually came into and went out of the bank).",
    `Period: ${period.label}`,
  ];
  if (account) {
    out.push(`Account: ${account.name} only. The business's other accounts aren't included.`);
  }
  const accountName = new Map(args.balances.map((b) => [b.accountId, b.name]));

  if (pnl.count === 0 && pnl.notCounted.count === 0) {
    out.push("No bank transactions in this period.");
  } else {
    out.push("", `Money in: ${rupees(pnl.moneyIn)}`, ...lines(pnl.inBySource));
    out.push("", `Money out: ${rupees(pnl.moneyOut)}`, ...lines(pnl.outByCategory));
    out.push("", `Net: ${pnl.net >= 0 ? "profit" : "loss"} of ${rupees(Math.abs(pnl.net))}`);
  }

  if (previous && period.previous) {
    const change = pnl.net - previous.net;
    out.push(
      "",
      `Compared with ${period.previous.label}: money in ${rupees(previous.moneyIn)}, money out ${rupees(previous.moneyOut)}, net ${signed(previous.net)}. Net change: ${signed(change)}.`,
    );
  }

  if (pnl.unsorted.count) {
    out.push(
      "",
      `Unsorted: ${pnl.unsorted.count} transaction${pnl.unsorted.count === 1 ? " isn't" : "s aren't"} categorised in Zoho yet (${rupees(pnl.unsorted.moneyIn)} in, ${rupees(pnl.unsorted.moneyOut)} out). They're in the totals; money out lists them as "Unsorted" until they're categorised in Zoho Books.`,
    );
  }
  if (pnl.toMatch.count) {
    out.push(
      "",
      `To see to in Zoho: ${pnl.toMatch.count} client payment${pnl.toMatch.count === 1 ? "" : "s"}, supplier bill${pnl.toMatch.count === 1 ? "" : "s"} paid or refund${pnl.toMatch.count === 1 ? "" : "s"} (${rupees(pnl.toMatch.moneyIn)} in, ${rupees(pnl.toMatch.moneyOut)} out). They're in the totals and listed by name; match them with their invoices and bills in Zoho Books (Banking), and record refunds there with their GST.`,
      ...pnl.toMatch.lines.slice(0, MAX_TO_MATCH).map((l) => {
        const where = account ? "" : accountName.get(l.accountId ?? "");
        return `- ${l.date ? formatDay(l.date) : "no date"}: ${l.name}, ${rupees(l.amount)} ${l.direction}${where ? `, in ${where}` : ""}`;
      }),
      ...(pnl.toMatch.lines.length > MAX_TO_MATCH
        ? [`- and ${pnl.toMatch.lines.length - MAX_TO_MATCH} more`]
        : []),
    );
  }
  if (pnl.notCounted.count) {
    out.push(
      "",
      `Not counted: ${pnl.notCounted.count} transfer${pnl.notCounted.count === 1 ? "" : "s"} between the business's own accounts or owner money in/out, ${rupees(pnl.notCounted.amount)}. These aren't profit or loss.`,
    );
  }

  const balances = account
    ? args.balances.filter((b) => b.accountId === account.id)
    : args.balances;
  if (balances.length) {
    out.push("", account ? "Account:" : "Accounts:", ...balances.map(accountLine));
  }

  const freshness = [
    args.syncedAt
      ? `Bank data last updated from Zoho ${syncedAtFormat.format(args.syncedAt)}.`
      : "",
    args.latestTransaction ? `Newest bank transaction: ${formatDay(args.latestTransaction)}.` : "",
    "Bank feeds bring in the previous day's transactions once a day, so today's aren't in yet.",
  ].filter(Boolean);
  out.push("", freshness.join(" "));
  if (args.staleReason) out.push(args.staleReason);

  return out.join("\n");
}

/**
 * One account: the bank's own balance when there's a feed, otherwise Zoho's
 * book balance (which leaves out uncategorised lines), plus anything the
 * client has to do to keep the feed coming.
 */
export function accountLine(b: BankBalance): string {
  const parts = [
    b.bankBalance != null
      ? `balance ${rupees(b.bankBalance)} as reported by the bank`
      : `balance in Zoho ${rupees(b.balance)} (counts only categorised transactions; no bank feed on this account)`,
  ];
  if (b.feedLastRefreshed) parts.push(`feed last refreshed ${b.feedLastRefreshed}`);
  if (b.feedStatus && b.feedStatus.toLowerCase() !== "active") {
    parts.push(`feed status: ${b.feedStatus}`);
  }
  if (b.needsOtp) {
    parts.push(
      "ACTION: the bank asks for an OTP each time, so someone must open Zoho Books → Banking → this account → Refresh Feeds once a day",
    );
  }
  if (b.consentExpired) {
    parts.push(
      "ACTION: the bank's consent for the feed has expired; reconnect the bank in Zoho Books",
    );
  } else if (b.consentDaysLeft != null && b.consentDaysLeft <= 7) {
    parts.push(
      `ACTION: the bank's consent for the feed runs out in ${b.consentDaysLeft} day${b.consentDaysLeft === 1 ? "" : "s"}; renew it in Zoho Books`,
    );
  }
  return `- ${b.name}: ${parts.join("; ")}`;
}

/** The account the user means: by id, by exact name, or the only one whose name contains it. */
export function findBalanceAccount(balances: BankBalance[], wanted: string): BankBalance | null {
  const w = wanted.trim().toLowerCase();
  if (!w) return null;
  const byId = balances.find((b) => b.accountId === wanted.trim());
  if (byId) return byId;
  const exact = balances.find((b) => b.name.trim().toLowerCase() === w);
  if (exact) return exact;
  const partial = balances.filter((b) => b.name.toLowerCase().includes(w));
  return partial.length === 1 ? partial[0] : null;
}

/** What to say when the org has no bank or card account in Zoho yet. */
export const NO_BANK_ACCOUNT_MESSAGE =
  "No bank account is connected in Zoho Books yet, so there's no bank P&L. To connect one: in Zoho Books open Banking → Add Bank or Credit Card, find the bank, log in and enter the OTP the bank sends. Zoho then brings in the bank statement once a day, and the P&L works from the next morning.";
