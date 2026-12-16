/**
 * Accounts as the journal flow sees them, whichever books they live in (Zoho
 * Books or FinAI's own ledger), and how a name from the chat is matched to one.
 *
 * Pure: no database or network, so it's tested directly.
 */

export type AccountGroup = "asset" | "liability" | "equity" | "income" | "expense";

export interface LedgerAccount {
  id: string;
  name: string;
  code?: string | null;
  group: AccountGroup;
  /** A bank, cash or card account: its balance can legitimately dip below zero. */
  isCashOrBank?: boolean;
}

/** Kinds of account FinAI may open when a journal needs one that doesn't exist. */
export const NEW_ACCOUNT_KINDS = [
  "prepaid",
  "current_asset",
  "fixed_asset",
  "current_liability",
  "long_term_liability",
  "equity",
  "income",
  "expense",
] as const;
export type NewAccountKind = (typeof NEW_ACCOUNT_KINDS)[number];

export const KIND_GROUP: Record<NewAccountKind, AccountGroup> = {
  prepaid: "asset",
  current_asset: "asset",
  fixed_asset: "asset",
  current_liability: "liability",
  long_term_liability: "liability",
  equity: "equity",
  income: "income",
  expense: "expense",
};

/** Lower case, "&" as "and", apostrophes and punctuation dropped, single spaces. */
export function normaliseName(name: string): string {
  return name
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export type AccountMatch =
  | { kind: "found"; account: LedgerAccount }
  | { kind: "ambiguous"; options: LedgerAccount[] }
  | { kind: "missing"; suggestions: LedgerAccount[] };

// Words too common to say two account names are alike.
const STOP_WORDS = new Set(["and", "the", "for", "from", "with", "account", "accounts"]);
const tokens = (s: string) =>
  normaliseName(s)
    .split(" ")
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));

/**
 * Match a name from the chat to one account. Only an exact name or code, or a
 * single account whose name contains the whole query, counts as found. Anything
 * looser comes back as suggestions so the user, not FinAI, picks the account.
 */
export function matchAccount(query: string, accounts: LedgerAccount[]): AccountMatch {
  const q = normaliseName(query);
  if (!q) return { kind: "missing", suggestions: [] };

  const exact = accounts.filter((a) => normaliseName(a.name) === q);
  if (exact.length === 1) return { kind: "found", account: exact[0] };
  if (exact.length > 1) return { kind: "ambiguous", options: exact.slice(0, 5) };

  const byCode = accounts.filter((a) => a.code && normaliseName(a.code) === q);
  if (byCode.length === 1) return { kind: "found", account: byCode[0] };

  const containing = accounts.filter((a) => ` ${normaliseName(a.name)} `.includes(` ${q} `));
  if (containing.length === 1) return { kind: "found", account: containing[0] };
  if (containing.length > 1) return { kind: "ambiguous", options: containing.slice(0, 5) };

  const wanted = new Set(tokens(query));
  const scored = accounts
    .map((a) => ({
      a,
      score: tokens(a.name).filter(
        (t) => wanted.has(t) || [...wanted].some((w) => t.startsWith(w) || w.startsWith(t)),
      ).length,
    }))
    .filter((s) => s.score > 0)
    .sort((x, y) => y.score - x.score || x.a.name.localeCompare(y.a.name));
  return { kind: "missing", suggestions: scored.slice(0, 5).map((s) => s.a) };
}

/**
 * An account's balance the way people read it: assets and expenses count debits
 * up, liabilities, equity and income count credits up.
 */
export function naturalBalance(group: AccountGroup, debitMinusCredit: number): number {
  const v = group === "asset" || group === "expense" ? debitMinusCredit : -debitMinusCredit;
  return Math.round(v * 100) / 100 || 0;
}

/** Accounts whose running balance is worth showing (not income or expense). */
export function showsBalance(group: AccountGroup): boolean {
  return group === "asset" || group === "liability" || group === "equity";
}
