import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  type BankStatementUpload,
  bankStatementUploads,
  type StatementLine,
  type ZohoConnection,
} from "@/lib/db/schema";
import {
  listZohoBankTransactions,
  listZohoStatementAccounts,
  toBankTransactionRow,
} from "@/lib/zoho/bank";
import { zohoFetch } from "@/lib/zoho/client";
import type { ZohoBankAccount } from "@/lib/zoho/types";
import { syncBankTransactions } from "./sync";

/**
 * Importing a statement someone sent on WhatsApp into the org's Zoho Books,
 * as if they had used Banking → Import Statement there. Lines Zoho already
 * has for that account (from the bank feed, or an earlier import) are left
 * out, so nothing is counted twice. FinAI's own copy is refreshed afterwards,
 * so the P&L includes the new lines straight away.
 */

export type PickedAccount =
  | { kind: "account"; account: ZohoBankAccount }
  | { kind: "choose" }
  | { kind: "unknown_id" };

/**
 * The account a statement goes into: the one the user named, or the one whose
 * number matches the statement's. Never just the only account there is: a
 * statement for an account Zoho doesn't have yet would land in the wrong one.
 */
export function pickAccount(
  accounts: ZohoBankAccount[],
  accountId?: string,
  accountLast4?: string | null,
): PickedAccount {
  if (accountId) {
    const account = accounts.find((a) => a.account_id === accountId);
    return account ? { kind: "account", account } : { kind: "unknown_id" };
  }
  if (accountLast4) {
    const matches = accounts.filter((a) =>
      (a.account_number ?? "").replace(/\D/g, "").endsWith(accountLast4),
    );
    if (matches.length === 1) return { kind: "account", account: matches[0] };
  }
  return { kind: "choose" };
}

const lineKey = (date: string, direction: "in" | "out", amount: number | string) =>
  `${date}|${direction}|${Math.round(Number(amount) * 100)}`;

/**
 * Leave out the lines Zoho already has: same date, same direction, same
 * amount. Counted, so two genuine ₹500 payments on one day both stay when
 * Zoho has only one of them.
 */
export function skipExisting(
  lines: StatementLine[],
  existing: { date: string; direction: "in" | "out"; amount: number | string }[],
): { fresh: StatementLine[]; skipped: number } {
  const have = new Map<string, number>();
  for (const e of existing) {
    const key = lineKey(e.date, e.direction, e.amount);
    have.set(key, (have.get(key) ?? 0) + 1);
  }
  const fresh: StatementLine[] = [];
  let skipped = 0;
  for (const l of lines) {
    const key = lineKey(l.date, l.direction, l.amount);
    const left = have.get(key) ?? 0;
    if (left > 0) {
      have.set(key, left - 1);
      skipped++;
    } else {
      fresh.push(l);
    }
  }
  return { fresh, skipped };
}

/**
 * The body of POST /bankstatements. A statement says it from the bank's side:
 * "credit" is money in, "debit" is money out. (Zoho flips it to the books'
 * side when it lists the lines afterwards.)
 */
export function toZohoStatement(accountId: string, lines: StatementLine[], idPrefix: string) {
  const dates = lines.map((l) => l.date).sort();
  return {
    account_id: accountId,
    start_date: dates[0],
    end_date: dates[dates.length - 1],
    transactions: lines.map((l, i) => ({
      transaction_id: `${idPrefix}-${i + 1}`,
      date: l.date,
      debit_or_credit: l.direction === "in" ? "credit" : "debit",
      amount: l.amount,
      description: l.description,
      ...(l.reference ? { reference_number: l.reference } : {}),
    })),
  };
}

const CHUNK = 500;

export type ImportOutcome =
  | { kind: "no_accounts" }
  | { kind: "choose_account"; accounts: ZohoBankAccount[]; unknownId: boolean }
  | { kind: "already_imported"; upload: BankStatementUpload }
  | { kind: "busy" }
  | {
      kind: "imported";
      account: ZohoBankAccount;
      imported: number;
      skipped: number;
      /** FinAI's copy couldn't be refreshed, so the P&L may lag until the next sync. */
      syncFailed: boolean;
    };

export async function importStatementUpload(args: {
  orgId: string;
  conn: ZohoConnection;
  upload: BankStatementUpload;
  accountId?: string;
  now?: Date;
}): Promise<ImportOutcome> {
  const { orgId, conn, upload } = args;
  if (upload.status === "imported") return { kind: "already_imported", upload };

  const accounts = await listZohoStatementAccounts(conn);
  if (!accounts.length) return { kind: "no_accounts" };
  const picked = pickAccount(accounts, args.accountId, upload.accountLast4);
  if (picked.kind !== "account") {
    return { kind: "choose_account", accounts, unknownId: picked.kind === "unknown_id" };
  }
  const { account } = picked;

  // Claim it, so two messages can't import the same statement at once.
  const [claimed] = await db
    .update(bankStatementUploads)
    .set({ status: "importing" })
    .where(and(eq(bankStatementUploads.id, upload.id), eq(bankStatementUploads.status, "ready")))
    .returning({ id: bankStatementUploads.id });
  if (!claimed) return { kind: "busy" };

  let imported = 0;
  let skipped = 0;
  try {
    const range = { from: upload.dateFrom, to: upload.dateTo };
    const existing = (await listZohoBankTransactions(conn, account.account_id, range))
      .map((t) => toBankTransactionRow(orgId, account, t))
      .filter((r) => r !== null);
    const { fresh, skipped: already } = skipExisting(upload.lines, existing);
    skipped = already;

    for (let i = 0; i < fresh.length; i += CHUNK) {
      const chunk = fresh.slice(i, i + CHUNK);
      await zohoFetch(conn, "/bankstatements", {
        method: "POST",
        body: toZohoStatement(
          account.account_id,
          chunk,
          `finai-${upload.id.slice(0, 10)}-${i / CHUNK + 1}`,
        ),
      });
      imported += chunk.length;
    }
  } catch (err) {
    // Hand it back, so it can be tried again. Lines that did reach Zoho are
    // skipped next time as already there.
    await db
      .update(bankStatementUploads)
      .set({ status: "ready" })
      .where(eq(bankStatementUploads.id, upload.id));
    throw err;
  }

  await db
    .update(bankStatementUploads)
    .set({
      status: "imported",
      zohoAccountId: account.account_id,
      zohoAccountName: account.account_name.slice(0, 255),
      importedCount: imported,
      skippedCount: skipped,
      importedAt: args.now ?? new Date(),
    })
    .where(eq(bankStatementUploads.id, upload.id));

  let syncFailed = false;
  try {
    await syncBankTransactions(orgId, conn, { from: upload.dateFrom, to: upload.dateTo }, args.now);
  } catch (err) {
    console.error("[statement-import] imported, but couldn't refresh FinAI's copy:", err);
    syncFailed = true;
  }
  return { kind: "imported", account, imported, skipped, syncFailed };
}
