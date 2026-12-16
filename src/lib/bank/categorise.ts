import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { anthropic } from "@/lib/ai/claude";
import { db } from "@/lib/db/client";
import {
  type BankCategoryRule,
  type BankLineCategory,
  bankCategoryRules,
  bankLineCategories,
  bankTransactions,
  type ZohoConnection,
} from "@/lib/db/schema";
import { createId } from "@/lib/db/utils";
import {
  categoriseZohoBankLine,
  listZohoChartOfAccounts,
  type ZohoCategorisation,
  type ZohoChartAccount,
} from "@/lib/zoho/bank";
import { ZohoApiError } from "@/lib/zoho/client";
import { counterpartyKey } from "./counterparty";
import { type DateRange, formatDay, formatRange } from "./periods";
import { rupees } from "./report";

/**
 * Sorting uncategorised bank lines into the business's Zoho Books accounts,
 * over WhatsApp: FinAI suggests a category for each line, the user corrects
 * what's wrong in chat, and only when they say OK is anything recorded in
 * Zoho. What they confirm is remembered per counterparty ("Swiggy is Meals
 * and Entertainment"), so the next statement is sorted the same way.
 */

// Fast enough to sort a month's lines inside the WhatsApp reply. The user
// checks every suggestion before anything is recorded.
export const CATEGORISE_MODEL = "claude-haiku-5-5";

/** How a line can be filed, and which accounts each kind is filed under. */
export const KINDS = {
  expense: { direction: "out", group: "expense", label: "Expense" },
  supplier_payment: {
    direction: "out",
    group: null,
    label: "Paid a supplier's bill (to match with the bill in Zoho)",
  },
  own_transfer: { direction: "both", group: "own", label: "Transfer between own accounts" },
  owner_drawings: { direction: "out", group: "equity", label: "Owner took money out" },
  client_payment: {
    direction: "in",
    group: null,
    label: "Payment from a client (to match with the invoice in Zoho)",
  },
  other_income: { direction: "in", group: "income", label: "Other income" },
  interest_income: { direction: "in", group: "income", label: "Interest" },
  owner_contribution: { direction: "in", group: "equity", label: "Owner put money in" },
  // Zoho India won't file a refund from Banking without its GST, so it's left
  // for the user to record there.
  refund: {
    direction: "in",
    group: null,
    label: "Refund of an expense (to record in Zoho with its GST)",
  },
} as const;

export type CategoryKind = keyof typeof KINDS;
const KIND_NAMES = Object.keys(KINDS) as [CategoryKind, ...CategoryKind[]];
type Group = "expense" | "income" | "equity" | "own";

/**
 * Kinds that stay uncategorised in Zoho, for the user to match with an
 * invoice or bill there, or (refunds) to record with their GST.
 */
const LEFT_FOR_ZOHO = new Set<string>(["client_payment", "supplier_payment", "refund"]);

export interface CategoryAccount {
  id: string;
  name: string;
  type: string;
}
export type CategoryOptions = Record<Group, CategoryAccount[]>;

const GROUP_TYPES: Record<Group, Set<string>> = {
  expense: new Set(["expense", "cost_of_goods_sold", "other_expense"]),
  income: new Set(["income", "other_income"]),
  equity: new Set(["equity"]),
  own: new Set(["bank", "credit_card", "cash"]),
};

/** The accounts lines can be filed under, from the org's chart of accounts. */
export function toCategoryOptions(chart: ZohoChartAccount[]): CategoryOptions {
  const options: CategoryOptions = { expense: [], income: [], equity: [], own: [] };
  for (const a of chart) {
    if (a.is_active === false) continue;
    const name = a.account_name.trim().toLowerCase();
    // Filing a line as "Uncategorized" would hide it, not sort it. Zoho keeps
    // "Sales" for invoices and refuses it from Banking (checked against Zoho).
    if (name === "uncategorized" || name === "sales") continue;
    for (const group of Object.keys(GROUP_TYPES) as Group[]) {
      if (GROUP_TYPES[group].has(a.account_type)) {
        options[group].push({ id: a.account_id, name: a.account_name, type: a.account_type });
      }
    }
  }
  return options;
}

export function kindFits(kind: CategoryKind, direction: "in" | "out"): boolean {
  const d = KINDS[kind].direction;
  return d === "both" || d === direction;
}

/** The account called `name` that a line of this kind can be filed under, if any. */
export function findCategory(
  options: CategoryOptions,
  kind: CategoryKind,
  name: string | null | undefined,
  lineAccountId?: string,
): CategoryAccount | null {
  const group = KINDS[kind].group;
  if (!group || !name) return null;
  return matchAccount(
    options[group].filter((a) => a.id !== lineAccountId),
    name,
  );
}

/** The account in `pool` called `name`: exactly, or the only one whose name contains it. */
function matchAccount(pool: CategoryAccount[], name: string): CategoryAccount | null {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return null;
  const exact = pool.find((a) => a.name.trim().toLowerCase() === wanted);
  if (exact) return exact;
  const partial = pool.filter((a) => a.name.toLowerCase().includes(wanted));
  return partial.length === 1 ? partial[0] : null;
}

export { counterpartyKey } from "./counterparty";

// ---------------------------------------------------------------------------
// Suggesting

/** A line to sort: one uncategorised bank line in FinAI's copy. */
export interface LineToSort {
  zohoTransactionId: string;
  zohoAccountId: string;
  date: string;
  amount: number;
  direction: "in" | "out";
  description: string | null;
  referenceNumber: string | null;
}

export interface Suggestion {
  counterparty: string;
  kind: CategoryKind | "unknown";
  category: CategoryAccount | null;
  /**
   * rule: as the user filed this party before; ai: Claude is sure; guess:
   * Claude's best guess; user: what the user said in chat.
   */
  source: "rule" | "ai" | "guess" | "user";
}

const Sorted = z.object({
  lines: z.array(
    z.object({
      n: z.number().int().describe("The line's number, as given."),
      counterparty: z.string().describe("Who was paid, or who paid, in plain words."),
      kind: z.enum([...KIND_NAMES, "unknown"]),
      category: z
        .string()
        .nullable()
        .describe("Exact account name from the lists, or null where the kind takes none."),
      sure: z.boolean(),
    }),
  ),
});
type Sorted = z.infer<typeof Sorted>;

function instructions(options: CategoryOptions): string {
  const names = (g: Group) => options[g].map((a) => a.name).join("; ") || "(none)";
  return `You sort an Indian business's bank statement lines into its Zoho Books accounts.

For every line give:
- counterparty: who was paid, or who paid, in plain words, taken from the narration. UPI, NEFT, IMPS, RTGS and ACH narrations carry the name between codes: "UPI-SWIGGY-swiggy@icici-TEAM LUNCH" is Swiggy; "NEFT CR-ICIC0000001-ACME LABS PVT LTD-INV 0007" is Acme Labs Pvt Ltd. For bank charges and interest, the bank's name if shown, else "Bank". Spell the same party the same way every time.
- kind:
  expense: money out for running the business (rent, salaries, software, travel, food, fees, bank charges)
  supplier_payment: money out paying a supplier's bill, when the narration names a business and a bill or invoice
  own_transfer: money moved to or from another of the business's own accounts (listed below), or paying its own credit card bill
  owner_drawings: money out to the owner personally
  client_payment: money in from a customer for the business's work or a sale, with or without an invoice number
  other_income: other money in that isn't from a customer
  interest_income: interest the bank paid
  owner_contribution: the owner putting money in
  refund: money in that refunds an earlier expense
  unknown: only when none of the listed accounts could hold the line: tax paid to the government (GST, TDS, advance tax), loan repayments to a lender, investments. A card's EMI instalment for a purchase is an expense, filed by what was bought; GST or fees the card or bank charges are bank charges.
- category: the exact account name from the lists below. For expense, an expense account; for other_income and interest_income, an income account; for owner_drawings and owner_contribution, an equity account; for own_transfer, the other own account. null for supplier_payment, client_payment, refund and unknown. Never name an account that isn't listed.
- sure: false whenever you're guessing.

Always give your best guess of kind and category, even from a merchant's name alone (a fuel station is travel or automobile, a cinema is entertainment, a shop abroad during a trip is travel); set sure to false when you do. The user checks every guess before anything is recorded.

Expense accounts: ${names("expense")}
Income accounts: ${names("income")}
Equity accounts: ${names("equity")}
Own accounts: ${names("own")}`;
}

/**
 * Which account the lines are from, when they're all from one (a statement),
 * so a transfer names the other account and a card's bill payment is seen
 * for what it is.
 */
export function fromAccount(
  lines: Pick<LineToSort, "zohoAccountId">[],
  options: CategoryOptions,
): string {
  const ids = new Set(lines.map((l) => l.zohoAccountId));
  const account = ids.size === 1 ? options.own.find((a) => ids.has(a.id)) : undefined;
  if (!account) return "";
  const card = account.type === "credit_card";
  return `\n\nThese lines are all from ${account.name}${card ? ", a credit card" : ""}. For own_transfer, name the other account, never this one.${card ? " Money in on a credit card is usually its bill being paid from one of the bank accounts: own_transfer, naming the bank account (a guess if the narration doesn't say which)." : ""}`;
}

const CHUNK = 120;

async function sortChunk(
  lines: LineToSort[],
  offset: number,
  options: CategoryOptions,
): Promise<Sorted["lines"]> {
  const table = lines
    .map(
      (l, i) =>
        `${offset + i + 1} | ${l.date} | ${l.direction} | ${l.amount} | ${(l.description ?? "").replace(/\s+/g, " ")} | ${l.referenceNumber ?? ""}`,
    )
    .join("\n");
  const message = await anthropic()
    .messages.stream(
      {
        model: CATEGORISE_MODEL,
        max_tokens: 32000,
        output_config: { format: zodOutputFormat(Sorted) },
        messages: [
          {
            role: "user",
            content: `${instructions(options)}${fromAccount(lines, options)}\n\nLines (n | date | in/out | amount in rupees | narration | reference):\n${table}`,
          },
        ],
      },
      { timeout: 120_000 },
    )
    .finalMessage();
  return message.parsed_output?.lines ?? [];
}

/**
 * FinAI's suggestion for each line: a saved mapping for the counterparty when
 * there is one, otherwise Claude's reading of the narration, marked as a
 * guess where Claude isn't sure. A line Claude can't place, or places under an
 * account that doesn't fit, comes back as unknown.
 */
export async function suggestFor(
  lines: LineToSort[],
  options: CategoryOptions,
  rules: BankCategoryRule[],
  sort: typeof sortChunk = sortChunk,
): Promise<Suggestion[]> {
  const chunks: Promise<Sorted["lines"]>[] = [];
  for (let i = 0; i < lines.length; i += CHUNK) {
    chunks.push(sort(lines.slice(i, i + CHUNK), i, options));
  }
  const byNumber = new Map((await Promise.all(chunks)).flat().map((s) => [s.n, s]));
  const ruleFor = new Map(rules.map((r) => [`${r.direction}|${r.counterparty}`, r]));

  return lines.map((line, i) => {
    const read = byNumber.get(i + 1);
    const counterparty =
      read?.counterparty.trim().slice(0, 255) ||
      (line.description ?? "").trim().slice(0, 60) ||
      "Unknown";

    const rule = ruleFor.get(`${line.direction}|${counterpartyKey(counterparty)}`);
    if (rule && rule.kind in KINDS) {
      const kind = rule.kind as CategoryKind;
      const category = KINDS[kind].group
        ? findCategory(options, kind, rule.categoryName, line.zohoAccountId)
        : null;
      if (kindFits(kind, line.direction) && (category || !KINDS[kind].group)) {
        return { counterparty, kind, category, source: "rule" };
      }
    }

    if (!read || read.kind === "unknown" || !kindFits(read.kind, line.direction)) {
      return { counterparty, kind: "unknown", category: null, source: "ai" };
    }
    const category = findCategory(options, read.kind, read.category, line.zohoAccountId);
    if (KINDS[read.kind].group && !category) {
      return { counterparty, kind: "unknown", category: null, source: "ai" };
    }
    return { counterparty, kind: read.kind, category, source: read.sure ? "ai" : "guess" };
  });
}

export type SuggestOutcome =
  | { kind: "nothing_to_sort" }
  | { kind: "suggested"; batchId: string; lines: BankLineCategory[] };

/**
 * Suggest categories for the uncategorised lines in a date range (in one
 * account, or all of them) and keep the suggestions as a new batch.
 */
export async function suggestCategories(args: {
  orgId: string;
  conn: ZohoConnection;
  range: DateRange;
  accountId?: string;
  now?: Date;
  sort?: typeof sortChunk;
}): Promise<SuggestOutcome> {
  const { orgId } = args;
  const rows = await db
    .select({
      zohoTransactionId: bankTransactions.zohoTransactionId,
      zohoAccountId: bankTransactions.zohoAccountId,
      date: bankTransactions.date,
      amount: bankTransactions.amount,
      direction: bankTransactions.direction,
      description: bankTransactions.description,
      referenceNumber: bankTransactions.referenceNumber,
      status: bankLineCategories.status,
      source: bankLineCategories.source,
      kind: bankLineCategories.kind,
      categoryAccountId: bankLineCategories.categoryAccountId,
      categoryName: bankLineCategories.categoryName,
      counterparty: bankLineCategories.counterparty,
    })
    .from(bankTransactions)
    .leftJoin(
      bankLineCategories,
      and(
        eq(bankLineCategories.orgId, bankTransactions.orgId),
        eq(bankLineCategories.zohoTransactionId, bankTransactions.zohoTransactionId),
      ),
    )
    .where(
      and(
        eq(bankTransactions.orgId, orgId),
        eq(bankTransactions.zohoStatus, "uncategorized"),
        gte(bankTransactions.date, args.range.from),
        lte(bankTransactions.date, args.range.to),
        args.accountId ? eq(bankTransactions.zohoAccountId, args.accountId) : undefined,
      ),
    )
    .orderBy(
      asc(bankTransactions.date),
      asc(bankTransactions.direction),
      desc(bankTransactions.amount),
    );

  // Leave out lines already filed (or being filed) in Zoho, which FinAI's copy
  // hasn't caught up with, and client payments and supplier bills the user
  // already said to match in Zoho.
  const open = rows.filter(
    (r) => r.status !== "recorded" && r.status !== "recording" && r.status !== "left",
  );
  const lines: LineToSort[] = open.map((r) => ({
    zohoTransactionId: r.zohoTransactionId,
    zohoAccountId: r.zohoAccountId,
    date: r.date,
    amount: Number(r.amount),
    direction: r.direction as "in" | "out",
    description: r.description,
    referenceNumber: r.referenceNumber,
  }));
  if (!lines.length) return { kind: "nothing_to_sort" };

  // A line the user already filed in chat keeps what they said; only the rest
  // are sorted (again).
  const fromUser = (i: number) => open[i].source === "user" && Boolean(open[i].kind);
  const toSort = lines.filter((_, i) => !fromUser(i));
  const [chart, rules] = await Promise.all([
    listZohoChartOfAccounts(args.conn),
    db.select().from(bankCategoryRules).where(eq(bankCategoryRules.orgId, orgId)),
  ]);
  const sorted = toSort.length
    ? await suggestFor(toSort, toCategoryOptions(chart), rules, args.sort)
    : [];
  let next = 0;
  const suggestions = lines.map((_, i) => {
    const r = open[i];
    if (!fromUser(i)) return sorted[next++];
    return {
      counterparty: r.counterparty ?? "Unknown",
      kind: r.kind as CategoryKind,
      category: r.categoryAccountId
        ? { id: r.categoryAccountId, name: r.categoryName ?? "", type: "" }
        : null,
      source: "user" as const,
    };
  });

  const batchId = createId();
  const now = args.now ?? new Date();
  const values = lines.map((l, i) => ({
    orgId,
    batchId,
    lineNo: i + 1,
    zohoTransactionId: l.zohoTransactionId,
    zohoAccountId: l.zohoAccountId,
    date: l.date,
    amount: l.amount.toFixed(2),
    direction: l.direction,
    description: l.description,
    referenceNumber: l.referenceNumber?.slice(0, 120) ?? null,
    counterparty: suggestions[i].counterparty,
    kind: suggestions[i].kind,
    categoryAccountId: suggestions[i].category?.id ?? null,
    categoryName: suggestions[i].category?.name.slice(0, 255) ?? null,
    source: suggestions[i].source,
    status: "suggested",
    error: null,
    createdAt: now,
    updatedAt: now,
    recordedAt: null,
  }));
  const saved: BankLineCategory[] = [];
  for (let i = 0; i < values.length; i += 500) {
    saved.push(
      ...(await db
        .insert(bankLineCategories)
        .values(values.slice(i, i + 500))
        .onConflictDoUpdate({
          target: [bankLineCategories.orgId, bankLineCategories.zohoTransactionId],
          set: {
            batchId: sql`excluded.batch_id`,
            lineNo: sql`excluded.line_no`,
            counterparty: sql`excluded.counterparty`,
            kind: sql`excluded.kind`,
            categoryAccountId: sql`excluded.category_account_id`,
            categoryName: sql`excluded.category_name`,
            source: sql`excluded.source`,
            status: sql`excluded.status`,
            error: sql`excluded.error`,
            updatedAt: sql`excluded.updated_at`,
          },
        })
        .returning()),
    );
  }
  return { kind: "suggested", batchId, lines: saved.sort((a, b) => a.lineNo - b.lineNo) };
}

// ---------------------------------------------------------------------------
// Showing a batch

const MAX_PARTIES = 6;
const MAX_UNSURE = 15;
const MAX_GUESSES = 25;

function lineList(numbers: number[]): string {
  if (numbers.length <= 6) return `line${numbers.length === 1 ? "" : "s"} ${numbers.join(", ")}`;
  return `${numbers.length} lines`;
}

const paise = (amount: string | number) => Math.round(Number(amount) * 100);

function groupName(l: BankLineCategory): string {
  if (l.kind === "client_payment")
    return "Payments from clients (left to match with their invoices in Zoho)";
  if (l.kind === "supplier_payment")
    return "Supplier bills paid (left to match with the bills in Zoho)";
  if (l.kind === "refund") return "Refunds (left to record in Zoho with their GST)";
  const kind = KINDS[l.kind as CategoryKind];
  if (l.kind === "expense") return l.categoryName ?? "Expense";
  return `${kind?.label ?? l.kind}${l.categoryName ? `: ${l.categoryName}` : ""}`;
}

/**
 * A batch as text for the assistant to show: what each category adds up to,
 * who's in it, and the lines FinAI isn't sure about, by number.
 */
export function describeBatch(lines: BankLineCategory[]): string {
  if (!lines.length) return "There are no lines to sort.";
  const recorded = lines.filter((l) => l.status === "recorded");
  const open = lines.filter((l) => l.status !== "recorded");
  const dates = lines.map((l) => l.date).sort();
  const out: string[] = [
    `${lines.length} uncategorised line${lines.length === 1 ? "" : "s"}, ${formatRange({ from: dates[0], to: dates[dates.length - 1] })}.`,
  ];

  let inPaise = 0;
  let outPaise = 0;
  let expensePaise = 0;
  let notCountedPaise = 0;
  for (const l of lines) {
    if (l.direction === "in") inPaise += paise(l.amount);
    else outPaise += paise(l.amount);
    if (l.kind === "expense") expensePaise += paise(l.amount);
    if (["own_transfer", "owner_drawings", "owner_contribution"].includes(l.kind)) {
      notCountedPaise += paise(l.amount);
    }
  }
  out.push(
    `Money in ${rupees(inPaise / 100)}, money out ${rupees(outPaise / 100)}, of which expenses ${rupees(expensePaise / 100)}.` +
      (notCountedPaise
        ? ` ${rupees(notCountedPaise / 100)} is transfers or owner money, which isn't profit or loss.`
        : ""),
  );

  const sure = open.filter((l) => l.kind !== "unknown");
  for (const direction of ["in", "out"] as const) {
    const groups = new Map<string, BankLineCategory[]>();
    for (const l of sure.filter((x) => x.direction === direction)) {
      const name = groupName(l);
      groups.set(name, [...(groups.get(name) ?? []), l]);
    }
    if (!groups.size) continue;
    out.push("", direction === "in" ? "Money in, suggested:" : "Money out, suggested:");
    const sorted = [...groups.entries()].sort(
      (a, b) =>
        b[1].reduce((s, l) => s + paise(l.amount), 0) -
        a[1].reduce((s, l) => s + paise(l.amount), 0),
    );
    for (const [name, items] of sorted) {
      const total = items.reduce((s, l) => s + paise(l.amount), 0);
      const parties = new Map<
        string,
        { paise: number; lines: number[]; rule: boolean; guess: boolean }
      >();
      for (const l of items) {
        const p = parties.get(l.counterparty) ?? {
          paise: 0,
          lines: [],
          rule: false,
          guess: false,
        };
        p.paise += paise(l.amount);
        p.lines.push(l.lineNo);
        p.rule ||= l.source === "rule";
        p.guess ||= l.source === "guess";
        parties.set(l.counterparty, p);
      }
      const shown = [...parties.entries()]
        .sort((a, b) => b[1].paise - a[1].paise)
        .slice(0, MAX_PARTIES)
        .map(
          ([party, p]) =>
            `${party} ${rupees(p.paise / 100)} (${lineList(p.lines)}${p.rule ? ", as you filed it before" : p.guess ? ", my guess" : ""})`,
        );
      const more = parties.size - shown.length;
      out.push(
        `- ${name}: ${rupees(total / 100)} (${items.length}): ${shown.join("; ")}${more > 0 ? `; and ${more} more` : ""}`,
      );
    }
  }

  const guesses = open.filter((l) => l.kind !== "unknown" && l.source === "guess");
  if (guesses.length) {
    out.push(
      "",
      `My guesses (${guesses.length}), included above; show each with the category picked and ask if they look right:`,
    );
    for (const l of guesses.slice(0, MAX_GUESSES)) {
      out.push(
        `- line ${l.lineNo}: ${formatDay(l.date)}, ${rupees(Number(l.amount))} ${l.direction}, ${l.counterparty} → ${groupName(l)}`,
      );
    }
    if (guesses.length > MAX_GUESSES) out.push(`- and ${guesses.length - MAX_GUESSES} more`);
  }

  const unsure = open.filter((l) => l.kind === "unknown");
  if (unsure.length) {
    out.push("", `No account fits (${unsure.length}), ask the user what these are:`);
    for (const l of unsure.slice(0, MAX_UNSURE)) {
      out.push(
        `- line ${l.lineNo}: ${formatDay(l.date)}, ${rupees(Number(l.amount))} ${l.direction}, "${l.description ?? ""}" (${l.counterparty})`,
      );
    }
    if (unsure.length > MAX_UNSURE) out.push(`- and ${unsure.length - MAX_UNSURE} more`);
  }
  const failed = open.filter((l) => l.status === "failed");
  if (failed.length) {
    out.push("", "Zoho refused these last time:");
    for (const l of failed.slice(0, 10))
      out.push(`- line ${l.lineNo} (${l.counterparty}): ${l.error}`);
  }
  if (recorded.length) {
    out.push(
      "",
      `${recorded.length} line${recorded.length === 1 ? " is" : "s are"} already recorded in Zoho.`,
    );
  }
  return out.join("\n");
}

/**
 * The dates and account a batch covers, to sort its lines again. The account
 * only when every line is from one (a statement).
 */
export function batchScope(
  lines: Pick<BankLineCategory, "date" | "zohoAccountId">[],
): { range: DateRange; accountId?: string } | null {
  if (!lines.length) return null;
  const dates = lines.map((l) => l.date).sort();
  const accounts = new Set(lines.map((l) => l.zohoAccountId));
  return {
    range: { from: dates[0], to: dates[dates.length - 1] },
    accountId: accounts.size === 1 ? lines[0].zohoAccountId : undefined,
  };
}

/** The latest batch for the org, or the one asked for. */
export async function loadBatch(orgId: string, batchId?: string): Promise<BankLineCategory[]> {
  let id = batchId;
  if (!id) {
    const [latest] = await db
      .select({ batchId: bankLineCategories.batchId })
      .from(bankLineCategories)
      .where(eq(bankLineCategories.orgId, orgId))
      .orderBy(desc(bankLineCategories.createdAt), desc(bankLineCategories.updatedAt))
      .limit(1);
    id = latest?.batchId;
  }
  if (!id) return [];
  return db
    .select()
    .from(bankLineCategories)
    .where(and(eq(bankLineCategories.orgId, orgId), eq(bankLineCategories.batchId, id)))
    .orderBy(asc(bankLineCategories.lineNo));
}

// ---------------------------------------------------------------------------
// Changing a suggestion

/** The kind a category implies for a line, when the user named only the account. */
export function kindForAccount(
  account: CategoryAccount,
  direction: "in" | "out",
): CategoryKind | null {
  const type = account.type;
  if (GROUP_TYPES.expense.has(type)) return direction === "out" ? "expense" : "refund";
  if (GROUP_TYPES.income.has(type)) {
    if (direction === "out") return null;
    return /interest/i.test(account.name) ? "interest_income" : "other_income";
  }
  if (GROUP_TYPES.equity.has(type))
    return direction === "out" ? "owner_drawings" : "owner_contribution";
  if (GROUP_TYPES.own.has(type)) return "own_transfer";
  return null;
}

export type ChangeOutcome =
  | { kind: "no_batch" }
  | { kind: "no_lines" }
  | { kind: "unknown_category"; options: string[] }
  | { kind: "wrong_direction" }
  | { kind: "changed"; changed: number; lines: BankLineCategory[] };

/**
 * Change what some lines in a batch are filed as: by line number, or every
 * line with a counterparty. With `remember`, the counterparty is filed the
 * same way next time.
 */
export async function changeCategories(args: {
  orgId: string;
  conn: ZohoConnection;
  batchId?: string;
  lineNumbers?: number[];
  counterparty?: string;
  kind?: CategoryKind;
  category?: string;
  remember: boolean;
  sender?: string;
  now?: Date;
}): Promise<ChangeOutcome> {
  const batch = await loadBatch(args.orgId, args.batchId);
  if (!batch.length) return { kind: "no_batch" };
  const party = args.counterparty ? counterpartyKey(args.counterparty) : "";
  const targets = batch.filter(
    (l) =>
      l.status !== "recorded" &&
      l.status !== "recording" &&
      ((args.lineNumbers?.length && args.lineNumbers.includes(l.lineNo)) ||
        (party &&
          (counterpartyKey(l.counterparty) === party ||
            counterpartyKey(l.counterparty).includes(party) ||
            counterpartyKey(l.description ?? "").includes(party)))),
  );
  if (!targets.length) return { kind: "no_lines" };

  const options = toCategoryOptions(await listZohoChartOfAccounts(args.conn));
  const all = [...options.expense, ...options.income, ...options.equity, ...options.own];
  const pool = args.kind
    ? KINDS[args.kind].group
      ? options[KINDS[args.kind].group as Group]
      : []
    : all;
  const choices = (name?: string) => {
    const words = (name ?? "")
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length > 2);
    const close = pool.filter((a) => words.some((w) => a.name.toLowerCase().includes(w)));
    return (close.length ? close : pool).map((a) => a.name).slice(0, 40);
  };

  let named: CategoryAccount | null = null;
  if (args.category) {
    named = matchAccount(pool, args.category);
    if (!named) return { kind: "unknown_category", options: choices(args.category) };
  } else if (!args.kind || KINDS[args.kind].group) {
    // Every kind but client and supplier payments is filed under an account.
    return { kind: "unknown_category", options: choices() };
  }

  const now = args.now ?? new Date();
  let changed = 0;
  const learned = new Map<string, typeof bankCategoryRules.$inferInsert>();
  for (const line of targets) {
    const direction = line.direction as "in" | "out";
    const kind = args.kind ?? (named ? kindForAccount(named, direction) : null);
    if (!kind || !kindFits(kind, direction)) continue;
    // A transfer can't go to the account it came from.
    if (named && named.id === line.zohoAccountId) continue;
    const category = KINDS[kind].group ? named : null;

    await db
      .update(bankLineCategories)
      .set({
        kind,
        categoryAccountId: category?.id ?? null,
        categoryName: category?.name.slice(0, 255) ?? null,
        source: "user",
        status: "suggested",
        error: null,
        updatedAt: now,
      })
      .where(eq(bankLineCategories.id, line.id));
    changed++;
    const key = counterpartyKey(line.counterparty);
    if (args.remember && key) {
      learned.set(`${direction}|${key}`, {
        orgId: args.orgId,
        counterparty: key,
        direction,
        kind,
        categoryAccountId: category?.id ?? null,
        categoryName: category?.name.slice(0, 255) ?? null,
        createdBy: args.sender ?? null,
        createdAt: now,
        updatedAt: now,
      });
    }
  }
  if (!changed) return { kind: "wrong_direction" };
  for (const rule of learned.values()) {
    await db
      .insert(bankCategoryRules)
      .values(rule)
      .onConflictDoUpdate({
        target: [
          bankCategoryRules.orgId,
          bankCategoryRules.direction,
          bankCategoryRules.counterparty,
        ],
        set: {
          kind: rule.kind,
          categoryAccountId: rule.categoryAccountId,
          categoryName: rule.categoryName,
          createdBy: rule.createdBy,
          updatedAt: now,
        },
      });
  }
  return { kind: "changed", changed, lines: await loadBatch(args.orgId, batch[0].batchId) };
}

// ---------------------------------------------------------------------------
// Recording in Zoho

/** How Zoho files a line of this kind. */
export function toZohoCategorisation(
  line: Pick<BankLineCategory, "kind" | "direction" | "zohoAccountId" | "categoryAccountId">,
  categoryType?: string,
): ZohoCategorisation | null {
  const bank = line.zohoAccountId;
  const other = line.categoryAccountId;
  if (!other) return null;
  const into = (
    transactionType: Extract<ZohoCategorisation, { kind: "transfer" }>["transactionType"],
  ) => ({ kind: "transfer", transactionType, fromAccountId: other, toAccountId: bank }) as const;
  const outOf = (
    transactionType: Extract<ZohoCategorisation, { kind: "transfer" }>["transactionType"],
  ) => ({ kind: "transfer", transactionType, fromAccountId: bank, toAccountId: other }) as const;
  switch (line.kind) {
    case "expense":
      return { kind: "expense", expenseAccountId: other };
    case "other_income":
      return into("other_income");
    case "interest_income":
      return into("interest_income");
    case "owner_contribution":
      return into("owner_contribution");
    case "owner_drawings":
      return outOf("owner_drawings");
    case "own_transfer":
      if (line.direction === "in") return into("transfer_fund");
      return outOf(categoryType === "credit_card" ? "card_payment" : "transfer_fund");
    default:
      return null;
  }
}

export interface RecordOutcome {
  recorded: number;
  /** Client payments and supplier bills, left for matching in Zoho. */
  left: number;
  failed: { lineNo: number; counterparty: string; reason: string }[];
  /** Lines nobody has said what they are yet. */
  notSure: number;
  /** Not reached in time; recording again picks them up. */
  remaining: number;
  /** Zoho stopped answering part way. */
  interrupted: boolean;
}

/**
 * Record a batch in Zoho Books, line by line, once the user has said OK.
 * Each line is claimed first, so two messages can't record it twice. What the
 * user confirmed is remembered for the next statement.
 */
export async function recordCategories(args: {
  orgId: string;
  conn: ZohoConnection;
  batchId?: string;
  /** Stop starting new lines after this long, so the reply goes out in time. */
  budgetMs?: number;
  sender?: string;
  now?: Date;
}): Promise<RecordOutcome | null> {
  const { orgId, conn } = args;
  const batch = await loadBatch(orgId, args.batchId);
  if (!batch.length) return null;
  const started = Date.now();
  const budget = args.budgetMs ?? 180_000;
  const now = args.now ?? new Date();

  const ready = (l: BankLineCategory) =>
    (l.status === "suggested" || l.status === "failed") &&
    l.kind in KINDS &&
    (LEFT_FOR_ZOHO.has(l.kind) || Boolean(l.categoryAccountId));
  const notSure = batch.filter(
    (l) => (l.status === "suggested" || l.status === "failed") && !ready(l),
  ).length;
  const ids = batch.filter(ready).map((l) => l.id);
  const claimed = ids.length
    ? await db
        .update(bankLineCategories)
        .set({ status: "recording", updatedAt: now })
        .where(
          and(
            inArray(bankLineCategories.id, ids),
            inArray(bankLineCategories.status, ["suggested", "failed"]),
          ),
        )
        .returning()
    : [];
  claimed.sort((a, b) => a.lineNo - b.lineNo);

  const types = new Map<string, string>();
  if (claimed.some((l) => l.kind === "own_transfer")) {
    for (const a of await listZohoChartOfAccounts(conn)) types.set(a.account_id, a.account_type);
  }

  const outcome: RecordOutcome = {
    recorded: 0,
    left: 0,
    failed: [],
    notSure,
    remaining: 0,
    interrupted: false,
  };
  const done: BankLineCategory[] = [];
  const setStatus = (id: string, status: string, error: string | null = null) =>
    db
      .update(bankLineCategories)
      .set({
        status,
        error,
        updatedAt: new Date(),
        recordedAt: status === "recorded" ? new Date() : null,
      })
      .where(eq(bankLineCategories.id, id));

  for (let i = 0; i < claimed.length; i++) {
    const line = claimed[i];
    if (outcome.interrupted || Date.now() - started > budget) {
      await setStatus(line.id, "suggested");
      outcome.remaining++;
      continue;
    }
    if (LEFT_FOR_ZOHO.has(line.kind)) {
      await setStatus(line.id, "left");
      outcome.left++;
      done.push(line);
      continue;
    }
    const as = toZohoCategorisation(line, types.get(line.categoryAccountId ?? ""));
    if (!as) {
      await setStatus(line.id, "suggested");
      outcome.notSure++;
      continue;
    }
    try {
      await categoriseZohoBankLine(
        conn,
        {
          transactionId: line.zohoTransactionId,
          bankAccountId: line.zohoAccountId,
          date: line.date,
          amount: Number(line.amount),
          description: line.description,
          reference: line.referenceNumber,
        },
        as,
      );
      await setStatus(line.id, "recorded");
      // Zoho's lists can take a while to show a line it has just filed (it
      // gets a new id), so FinAI updates its own copy now rather than
      // re-reading Zoho. The next sync swaps in Zoho's new id.
      await db
        .update(bankTransactions)
        .set({
          zohoStatus: "categorized",
          transactionType: as.kind === "expense" ? "expense" : as.transactionType,
          category: line.categoryName,
        })
        .where(
          and(
            eq(bankTransactions.orgId, orgId),
            eq(bankTransactions.zohoTransactionId, line.zohoTransactionId),
          ),
        );
      outcome.recorded++;
      done.push(line);
    } catch (err) {
      if (err instanceof ZohoApiError && err.status < 500) {
        const reason = err.reason ?? `Zoho said no (${err.status})`;
        await setStatus(line.id, "failed", reason.slice(0, 500));
        outcome.failed.push({ lineNo: line.lineNo, counterparty: line.counterparty, reason });
      } else {
        console.error("[categorise] Zoho stopped answering:", err);
        await setStatus(line.id, "suggested");
        outcome.remaining++;
        outcome.interrupted = true;
      }
    }
  }

  // What the user confirmed is how this counterparty is filed from now on,
  // unless they've already said otherwise.
  const rules = new Map<string, typeof bankCategoryRules.$inferInsert>();
  for (const l of done) {
    const key = counterpartyKey(l.counterparty);
    if (!key) continue;
    rules.set(`${l.direction}|${key}`, {
      orgId,
      counterparty: key,
      direction: l.direction,
      kind: l.kind,
      categoryAccountId: l.categoryAccountId,
      categoryName: l.categoryName,
      createdBy: args.sender ?? null,
      createdAt: now,
      updatedAt: now,
    });
  }
  if (rules.size) {
    await db
      .insert(bankCategoryRules)
      .values([...rules.values()])
      .onConflictDoNothing();
  }

  return outcome;
}
