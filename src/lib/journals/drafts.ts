import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { enqueueApproval } from "@/lib/approvals/enqueue";
import { db } from "@/lib/db/client";
import { approvalQueue } from "@/lib/db/schema";
import { logActivity } from "@/lib/trpc/routers/activity";
import { formatINR } from "@/lib/utils";
import { normalizePhone } from "@/lib/whatsapp/invoice-sender";
import {
  type AccountGroup,
  KIND_GROUP,
  type LedgerAccount,
  matchAccount,
  NEW_ACCOUNT_KINDS,
  naturalBalance,
  normaliseName,
  showsBalance,
} from "./accounts";
import { checkJournalLines, fromPaise, lineSide, totalsInPaise } from "./check";
import { type Ledger, ledgerForDraft, ledgerForOrg, type PostableLine } from "./ledger";

/**
 * Journal entries passed by chat. FinAI drafts the entry, shows the user the
 * debits, credits and what each balance will be, and holds it as a pending
 * `journal_entry` approval. Only the user's YES posts it, to Zoho Books when
 * the business has it connected, else to FinAI's own ledger.
 */

/** A YES this long after the draft no longer posts it; the entry is drafted again instead. */
export const JOURNAL_YES_WINDOW_MS = 24 * 60 * 60 * 1000;

export const journalDraftInput = z.object({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Date of the entry, YYYY-MM-DD. Defaults to today."),
  narration: z
    .string()
    .min(1)
    .max(300)
    .describe("What the entry is for, in a few words, e.g. 'Rapido wallet top-up and rides'."),
  reference: z.string().max(50).optional().describe("A reference number, if the user gave one."),
  lines: z
    .array(
      z.object({
        account: z
          .string()
          .describe(
            "The account's exact name from the chart of accounts, or a name in newAccounts.",
          ),
        debit: z.number().optional().describe("Debit amount in INR. Leave out on a credit line."),
        credit: z.number().optional().describe("Credit amount in INR. Leave out on a debit line."),
        description: z.string().max(200).optional(),
      }),
    )
    .min(2)
    .max(20)
    .describe("The entry's lines. Each line is a debit or a credit; debits must equal credits."),
  newAccounts: z
    .array(
      z.object({
        name: z
          .string()
          .min(2)
          .max(100)
          .describe("Name for the new account, e.g. 'Rapido Wallet'."),
        kind: z
          .enum(NEW_ACCOUNT_KINDS)
          .describe(
            "prepaid: wallets, advances, prepaid plans. current_asset / fixed_asset: other things the business owns. current_liability / long_term_liability: what it owes. equity, income, expense.",
          ),
      }),
    )
    .max(5)
    .optional()
    .describe(
      "Accounts to open when the entry is posted, only for names not in the chart of accounts.",
    ),
});
export type JournalDraftInput = z.infer<typeof journalDraftInput>;

const GROUPS = ["asset", "liability", "equity", "income", "expense"] as const;

const draftLine = z.object({
  /** null for an account opened when the entry is posted. */
  accountId: z.string().nullable(),
  accountName: z.string(),
  group: z.enum(GROUPS),
  isCashOrBank: z.boolean().optional(),
  newKind: z.enum(NEW_ACCOUNT_KINDS).optional(),
  debit: z.number(),
  credit: z.number(),
  description: z.string().optional(),
});

export const journalPayload = z.object({
  ledger: z.enum(["zoho", "finai"]),
  zohoConnectionId: z.string().nullable().optional(),
  date: z.string(),
  narration: z.string(),
  reference: z.string().optional(),
  lines: z.array(draftLine).min(2),
  /** The WhatsApp number that asked, digits only. Only it can answer YES. */
  requestedBy: z.string().nullable().optional(),
  userId: z.string().nullable().optional(),
  /** When it was last changed on the Approvals page; Approve there checks it. */
  lastEditedAt: z.string().optional(),
});
export type JournalPayload = z.infer<typeof journalPayload>;

export interface JournalContext {
  orgId: string;
  userId?: string | null;
  whatsappTo?: string | null;
  actor?: string;
}

/** Today in India, YYYY-MM-DD. */
export function todayInIndia(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
}

/**
 * A balance as the user reads it. An asset below zero shows a minus, since it
 * means more went out than came in. A liability or equity account below zero
 * (drawings, a loan repaid early) is a normal debit balance, so it shows "Dr".
 */
export function showBalance(group: AccountGroup, v: number): string {
  if (v >= 0) return formatINR(v);
  return group === "asset" ? `−${formatINR(-v)}` : `${formatINR(-v)} Dr`;
}

export interface BalanceChange {
  account: string;
  group: AccountGroup;
  before: number | null;
  after: number | null;
}

/**
 * Balances of the accounts the entry moves, before and after it. Bank and cash
 * are left out: FinAI's own ledger only knows the payments it recorded, so its
 * bank figure would mislead.
 */
async function balanceChanges(
  ledger: Ledger,
  lines: JournalPayload["lines"],
): Promise<BalanceChange[]> {
  const byAccount = new Map<
    string,
    { name: string; group: AccountGroup; account?: LedgerAccount; delta: number }
  >();
  for (const l of lines) {
    if (!showsBalance(l.group) || l.isCashOrBank) continue;
    const key = l.accountId ?? `new:${normaliseName(l.accountName)}`;
    const cur = byAccount.get(key) ?? {
      name: l.accountName,
      group: l.group,
      account: l.accountId ? { id: l.accountId, name: l.accountName, group: l.group } : undefined,
      delta: 0,
    };
    cur.delta += l.debit - l.credit;
    byAccount.set(key, cur);
  }

  const out: BalanceChange[] = [];
  for (const v of byAccount.values()) {
    let before: number | null = 0;
    if (v.account) {
      try {
        before = naturalBalance(v.group, await ledger.debitMinusCredit(v.account));
      } catch {
        before = null;
      }
    }
    out.push({
      account: v.name,
      group: v.group,
      before,
      after: before == null ? null : before + naturalBalance(v.group, v.delta),
    });
  }
  return out;
}

export type DraftJournalResult =
  | { status: "needs_fix"; problems: string[] }
  | {
      status: "unknown_accounts";
      accounts: { asked: string; options: string[] }[];
      hint: string;
    }
  | {
      status: "drafted";
      approvalId: string;
      postsTo: string;
      date: string;
      narration: string;
      entry: string[];
      total: string;
      balances: { account: string; before: string; after: string }[];
      newAccounts: string[];
      warnings: string[];
      next: string;
    };

export type MatchedJournal =
  | Extract<DraftJournalResult, { status: "needs_fix" | "unknown_accounts" }>
  | {
      status: "matched";
      lines: JournalPayload["lines"];
      changes: BalanceChange[];
      warnings: string[];
    };

/**
 * Check the entry's lines and match its accounts in the books it will post
 * to. Shared by a new draft and an edit of a held one, so both are checked the
 * same way.
 */
export async function matchJournal(
  ledger: Ledger,
  input: JournalDraftInput,
): Promise<MatchedJournal> {
  const problems = checkJournalLines(input.lines);
  if (problems.length) return { status: "needs_fix", problems };

  const accounts = await ledger.listAccounts();
  const opening = new Map(
    (input.newAccounts ?? []).map((a) => [
      normaliseName(a.name),
      { name: a.name.trim(), kind: a.kind },
    ]),
  );

  const lines: JournalPayload["lines"] = [];
  const unknown: { asked: string; options: string[] }[] = [];
  for (const line of input.lines) {
    // lineSide is non-null here: checkJournalLines passed.
    const side = lineSide(line);
    const amount = fromPaise(side?.paise ?? 0);
    const debit = side?.side === "debit" ? amount : 0;
    const credit = side?.side === "credit" ? amount : 0;

    const match = matchAccount(line.account, accounts);
    const toOpen = opening.get(normaliseName(line.account));
    if (
      match.kind === "found" &&
      (!toOpen || normaliseName(match.account.name) === normaliseName(line.account))
    ) {
      lines.push({
        accountId: match.account.id,
        accountName: match.account.name,
        group: match.account.group,
        isCashOrBank: match.account.isCashOrBank,
        debit,
        credit,
        description: line.description,
      });
    } else if (toOpen) {
      lines.push({
        accountId: null,
        accountName: toOpen.name,
        group: KIND_GROUP[toOpen.kind],
        newKind: toOpen.kind,
        debit,
        credit,
        description: line.description,
      });
    } else {
      const options =
        match.kind === "ambiguous"
          ? match.options
          : match.kind === "missing"
            ? match.suggestions
            : [];
      if (!unknown.some((u) => normaliseName(u.asked) === normaliseName(line.account))) {
        unknown.push({ asked: line.account, options: options.map((o) => o.name) });
      }
    }
  }

  if (unknown.length) {
    return {
      status: "unknown_accounts",
      accounts: unknown,
      hint: "Use one of the options exactly. If none fits and the user needs a new account (a wallet, a loan, an advance), add it to newAccounts with its kind and tell the user it will be opened.",
    };
  }

  const changes = await balanceChanges(ledger, lines);
  // Only assets: a wallet or advance can't hold less than nothing. Equity and
  // liabilities (drawings, say) can rightly sit on the debit side.
  const warnings = changes
    .filter(
      (c) =>
        c.group === "asset" && c.before != null && c.after != null && c.before >= 0 && c.after < 0,
    )
    .map(
      (c) =>
        `${c.account} would go below zero (${showBalance(c.group, c.after ?? 0)}): more would come out of it than is in it. An amount may be off, or an earlier entry missing.`,
    );
  return { status: "matched", lines, changes, warnings };
}

/** Check the entry, match its accounts and hold it for the user's YES. */
export async function draftJournal(
  ctx: JournalContext,
  input: JournalDraftInput,
): Promise<DraftJournalResult> {
  const problems = checkJournalLines(input.lines);
  if (problems.length) return { status: "needs_fix", problems };

  const ledger = await ledgerForOrg(ctx.orgId, ctx.userId);
  const matched = await matchJournal(ledger, input);
  if (matched.status !== "matched") return matched;
  const { lines, changes, warnings } = matched;

  const requestedBy = ctx.whatsappTo ? normalizePhone(ctx.whatsappTo) : null;
  const payload: JournalPayload = {
    ledger: ledger.kind,
    zohoConnectionId: ledger.zohoConnectionId ?? null,
    date: input.date ?? todayInIndia(),
    narration: input.narration.trim(),
    reference: input.reference?.trim() || undefined,
    lines,
    requestedBy,
    userId: ctx.userId ?? null,
  };

  // One journal waits per person, so a YES always means the latest one.
  if (requestedBy) {
    await db
      .update(approvalQueue)
      .set({ status: "rejected", reviewedAt: new Date() })
      .where(
        and(
          eq(approvalQueue.orgId, ctx.orgId),
          eq(approvalQueue.type, "journal_entry"),
          eq(approvalQueue.status, "pending"),
          sql`${approvalQueue.payload}->>'requestedBy' = ${requestedBy}`,
        ),
      );
  }

  const approval = await enqueueApproval({
    orgId: ctx.orgId,
    type: "journal_entry",
    payload,
    confidence: 80,
    sourceChannel: ctx.whatsappTo ? "whatsapp" : "web",
  });

  logActivity({
    orgId: ctx.orgId,
    actor: ctx.actor ?? "ai_whatsapp",
    action: "tool:draftJournalEntry",
    entityType: "approval",
    entityRef: approval.id,
    input: { narration: payload.narration, lines: input.lines.length },
    output: { approvalId: approval.id, postsTo: ledger.label },
  }).catch(() => {});

  const { debit } = totalsInPaise(input.lines);
  return {
    status: "drafted",
    approvalId: approval.id,
    postsTo: ledger.label,
    date: payload.date,
    narration: payload.narration,
    entry: lines.map(
      (l) =>
        `${l.debit > 0 ? "Dr" : "Cr"} ${l.accountName}${l.newKind ? " (new account)" : ""} ${formatINR(l.debit || l.credit)}`,
    ),
    total: formatINR(fromPaise(debit)),
    balances: changes.map((c) => ({
      account: c.account,
      before: c.before == null ? "unknown" : showBalance(c.group, c.before),
      after: c.after == null ? "unknown" : showBalance(c.group, c.after),
    })),
    newAccounts: [...new Set(lines.filter((l) => l.newKind).map((l) => l.accountName))],
    warnings,
    next: "Show the user the entry as a short list and the balances, and check any warnings with them, then ask them to reply YES to post it or NO to cancel. It is NOT posted until they reply YES.",
  };
}

export interface PostedJournal {
  postsTo: string;
  id: string;
  number?: string;
  narration: string;
  balances: { account: string; group: AccountGroup; balance: number }[];
}

/** Post a held journal: open any new accounts, post the entry, read the balances back. */
export async function postJournalApproval(
  row: typeof approvalQueue.$inferSelect,
): Promise<PostedJournal> {
  const p = journalPayload.parse(row.payload);
  const ledger = await ledgerForDraft(row.orgId, p);

  let accounts: LedgerAccount[] | null = null;
  const touched = new Map<string, LedgerAccount>();
  const lines: PostableLine[] = [];
  for (const l of p.lines) {
    let account: LedgerAccount;
    if (l.accountId) {
      account = {
        id: l.accountId,
        name: l.accountName,
        group: l.group,
        isCashOrBank: l.isCashOrBank,
      };
    } else {
      accounts ??= await ledger.listAccounts();
      const existing = accounts.find((a) => normaliseName(a.name) === normaliseName(l.accountName));
      account =
        existing ?? (await ledger.createAccount(l.accountName, l.newKind ?? "current_asset"));
      if (!existing) accounts.push(account);
    }
    touched.set(account.id, account);
    lines.push({
      accountId: account.id,
      debit: l.debit,
      credit: l.credit,
      description: l.description,
    });
  }

  const posted = await ledger.post({
    date: p.date,
    narration: p.narration,
    reference: p.reference,
    lines,
  });

  const balances: PostedJournal["balances"] = [];
  for (const a of touched.values()) {
    if (!showsBalance(a.group) || a.isCashOrBank) continue;
    try {
      balances.push({
        account: a.name,
        group: a.group,
        balance: naturalBalance(a.group, await ledger.debitMinusCredit(a)),
      });
    } catch {
      // The entry is posted; a balance we can't read just isn't shown.
    }
  }
  return {
    postsTo: ledger.label,
    id: posted.id,
    number: posted.number,
    narration: p.narration,
    balances,
  };
}

/**
 * Keep the posted journal's id on its approval, so the portal's Journals page
 * can tell which entries FinAI posted.
 */
export async function markJournalPosted(
  row: typeof approvalQueue.$inferSelect,
  posted: Pick<PostedJournal, "id" | "number">,
): Promise<void> {
  await db
    .update(approvalQueue)
    .set({
      payload: {
        ...(row.payload as object),
        posted: { id: posted.id, number: posted.number },
      },
    })
    .where(eq(approvalQueue.id, row.id));
}

/** The reply after posting, e.g. "✅ Posted to Zoho Books … Rapido Wallet now has ₹4,000." */
export function describePosted(j: PostedJournal): string {
  const what = j.number ? `journal ${j.number}` : "the journal";
  const lines = [`✅ Posted ${what} to ${j.postsTo}: ${j.narration}.`];
  for (const b of j.balances)
    lines.push(`${b.account} now has ${showBalance(b.group, b.balance)}.`);
  return lines.join("\n");
}

async function claim(row: typeof approvalQueue.$inferSelect, status: "approved" | "rejected") {
  const [claimed] = await db
    .update(approvalQueue)
    .set({ status, reviewedAt: new Date() })
    .where(and(eq(approvalQueue.id, row.id), eq(approvalQueue.status, "pending")))
    .returning();
  return claimed ?? null;
}

async function approve(row: typeof approvalQueue.$inferSelect, actor: string): Promise<string> {
  // Claim first so a double YES can't post twice; hand it back if posting fails.
  const claimed = await claim(row, "approved");
  if (!claimed) return "That journal entry was already handled.";

  try {
    const posted = await postJournalApproval(claimed);
    await markJournalPosted(claimed, posted);
    logActivity({
      orgId: row.orgId,
      actor,
      action: "approval:approved",
      entityType: "approval",
      entityRef: row.id,
      output: { journalId: posted.id, number: posted.number, postsTo: posted.postsTo },
    }).catch(() => {});
    return describePosted(posted);
  } catch (err) {
    await db
      .update(approvalQueue)
      .set({ status: "pending", reviewedAt: null })
      .where(eq(approvalQueue.id, row.id));
    const message = err instanceof Error ? err.message : String(err);
    logActivity({
      orgId: row.orgId,
      actor,
      action: "approval:post_failed",
      entityType: "approval",
      entityRef: row.id,
      output: { error: message },
      success: false,
    }).catch(() => {});
    console.error("[journals] couldn't post a journal:", err);
    return "I couldn't post the journal entry just now. Nothing was posted. Reply YES to try again in a moment.";
  }
}

async function reject(row: typeof approvalQueue.$inferSelect, actor: string): Promise<string> {
  const claimed = await claim(row, "rejected");
  if (!claimed) return "That journal entry was already handled.";
  logActivity({
    orgId: row.orgId,
    actor,
    action: "approval:rejected",
    entityType: "approval",
    entityRef: row.id,
    success: false,
  }).catch(() => {});
  return "❌ Cancelled. The journal entry wasn't posted.";
}

/**
 * A plain YES / NO from the person who asked for a journal posts or cancels it.
 * Returns null when they have none waiting (or a newer invoice is waiting on
 * them, which takes the answer instead), so the message carries on as normal.
 */
export async function resolvePendingJournalByText(args: {
  orgId: string;
  from: string;
  action: "approve" | "reject";
  actor?: string;
}): Promise<string | null> {
  const from = normalizePhone(args.from);
  const [journal] = await db
    .select()
    .from(approvalQueue)
    .where(
      and(
        eq(approvalQueue.orgId, args.orgId),
        eq(approvalQueue.type, "journal_entry"),
        eq(approvalQueue.status, "pending"),
        gt(approvalQueue.createdAt, new Date(Date.now() - JOURNAL_YES_WINDOW_MS)),
        sql`${approvalQueue.payload}->>'requestedBy' = ${from}`,
      ),
    )
    .orderBy(desc(approvalQueue.createdAt))
    .limit(1);
  if (!journal) return null;

  // An invoice to send, or a forwarded vendor invoice, put to this number after
  // the journal is what a YES answers: leave it to the invoice and bill paths.
  const newer = await db
    .select({ type: approvalQueue.type, payload: approvalQueue.payload })
    .from(approvalQueue)
    .where(
      and(
        eq(approvalQueue.orgId, args.orgId),
        inArray(approvalQueue.type, ["invoice_send", "bill_record"]),
        eq(approvalQueue.status, "pending"),
        gt(approvalQueue.createdAt, journal.createdAt),
      ),
    )
    .limit(20);
  const somethingNewer = newer.some((r) => {
    const p = r.payload as { whatsappTo?: unknown; notifiedNumbers?: unknown } | null;
    if (r.type === "bill_record") {
      return (
        Array.isArray(p?.notifiedNumbers) &&
        p.notifiedNumbers.some((n) => typeof n === "string" && normalizePhone(n) === from)
      );
    }
    return typeof p?.whatsappTo === "string" && normalizePhone(p.whatsappTo) === from;
  });
  if (somethingNewer) return null;

  const actor = args.actor ?? "ai_whatsapp";
  return args.action === "approve" ? approve(journal, actor) : reject(journal, actor);
}
