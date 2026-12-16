import { tool } from "ai";
import { z } from "zod";
import {
  batchScope,
  type CategoryKind,
  changeCategories,
  describeBatch,
  KINDS,
  loadBatch,
  recordCategories,
  suggestCategories,
} from "@/lib/bank/categorise";
import { formatRange } from "@/lib/bank/periods";
import { logActivity } from "@/lib/trpc/routers/activity";
import { findConnectionForUserOrg } from "@/lib/zoho/auth";
import type { BankStatementToolContext } from "./bank-statement";

/**
 * Sorting bank lines into categories over WhatsApp: FinAI suggests, the user
 * corrects in chat, and nothing is recorded in Zoho Books until they say OK.
 */

const NO_ZOHO = "No Zoho Books connection for this business yet. Connect Zoho in Settings first.";

/** What the assistant does with a batch of suggestions. */
export const SHOW_SUGGESTIONS =
  "Show the user the money in and out, then the categories grouped as above (category: amount, who). Then list " +
  'your guesses by line number with the category you picked (e.g. "2: Gotemba Premium Outlets ₹1,017.06 → ' +
  'Travel Expense") and ask whether they look right. Only ask what a line is when no account fits it. Ask them ' +
  'to reply OK to record everything as shown in Zoho Books, or to say what to change (for example "Swiggy is ' +
  'Staff Welfare" or "line 7 is rent"). Nothing is recorded until they say OK.';

const KIND_NAMES = Object.keys(KINDS) as [CategoryKind, ...CategoryKind[]];

export const suggestBankCategoriesParams = z.object({
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Leave out from and to to sort the latest suggestions again."),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  accountId: z
    .string()
    .optional()
    .describe("The Zoho bank account, when it's about one account's lines (a statement)."),
});

export function buildSuggestBankCategories(ctx: BankStatementToolContext) {
  return tool({
    description:
      "Suggest a category for every bank line between two dates that isn't categorised in Zoho Books yet. " +
      "Without dates, it sorts the latest suggestions again: FinAI guesses the lines that have no category, " +
      "keeping what the user already set. Use that when the user asks about lines with no category yet, or asks " +
      "you to sort or guess them. Nothing is recorded: show the suggestions to the user and wait for their OK.",
    inputSchema: suggestBankCategoriesParams,
    execute: async (input: z.infer<typeof suggestBankCategoriesParams>) => {
      const conn = await findConnectionForUserOrg(ctx.userId, ctx.orgId);
      if (!conn) return NO_ZOHO;
      let range = input.from && input.to ? { from: input.from, to: input.to } : null;
      let accountId = input.accountId;
      if (!range) {
        const latest = batchScope(await loadBatch(ctx.orgId));
        if (!latest) return "There are no suggestions yet. Give the dates to sort.";
        range = latest.range;
        accountId ??= latest.accountId;
      }
      const outcome = await suggestCategories({ orgId: ctx.orgId, conn, range, accountId });
      if (outcome.kind === "nothing_to_sort") {
        return `Every bank line from ${formatRange(range)} is already categorised in Zoho Books.`;
      }
      return `Suggested categories (nothing is recorded in Zoho yet):\n${describeBatch(outcome.lines)}\n\n${SHOW_SUGGESTIONS}`;
    },
  });
}

export const changeBankCategoriesParams = z.object({
  lineNumbers: z
    .array(z.number().int().positive())
    .optional()
    .describe("Line numbers from the suggestions, when the user referred to lines by number."),
  counterparty: z
    .string()
    .optional()
    .describe('Who was paid or who paid, e.g. "Swiggy": changes every line with them.'),
  category: z
    .string()
    .optional()
    .describe(
      'The Zoho account the user named, e.g. "Meals and Entertainment". Leave out for client or supplier payments.',
    ),
  kind: z
    .enum(KIND_NAMES)
    .optional()
    .describe(
      "Set when the user says what kind it is: client_payment (a customer's payment or a sale), supplier_payment, " +
        "own_transfer, owner_drawings, owner_contribution, other_income, interest_income, refund. Leave out for an " +
        "expense category.",
    ),
  remember: z
    .boolean()
    .default(true)
    .describe(
      "File this counterparty the same way next time. False if the user says it's a one-off.",
    ),
});

export function buildChangeBankCategories(ctx: BankStatementToolContext) {
  return tool({
    description:
      "Change the suggested category of some bank lines, as the user said: by line number or by who was paid. " +
      "Records nothing in Zoho; the user still has to say OK.",
    inputSchema: changeBankCategoriesParams,
    execute: async (input: z.infer<typeof changeBankCategoriesParams>) => {
      if (!input.lineNumbers?.length && !input.counterparty) {
        return "Say which lines: give lineNumbers or a counterparty.";
      }
      const conn = await findConnectionForUserOrg(ctx.userId, ctx.orgId);
      if (!conn) return NO_ZOHO;
      const outcome = await changeCategories({
        orgId: ctx.orgId,
        conn,
        lineNumbers: input.lineNumbers,
        counterparty: input.counterparty,
        kind: input.kind,
        category: input.category,
        remember: input.remember,
        sender: ctx.sender,
      });
      switch (outcome.kind) {
        case "no_batch":
          return "There are no suggested categories to change. Suggest categories first.";
        case "no_lines":
          return "No line in the latest suggestions matches that (or those lines are already recorded). Check the line numbers or the name with the user.";
        case "wrong_direction":
          return "That doesn't fit those lines: money in can't be an expense, and money out can't be a client's payment or income. Check with the user.";
        case "unknown_category":
          return `Zoho Books has no account by that name. Ask the user which of these they mean (or to add the account in Zoho Books first): ${outcome.options.join("; ")}.`;
        case "changed":
          return (
            `Changed ${outcome.changed} line${outcome.changed === 1 ? "" : "s"}` +
            `${input.remember ? ", and FinAI will file them the same way next time" : ""}. ` +
            `Latest suggestions:\n${describeBatch(outcome.lines)}\n\n` +
            "Tell the user briefly what changed, and ask for OK to record (or more changes)."
          );
      }
    },
  });
}

export function buildRecordBankCategories(ctx: BankStatementToolContext) {
  return tool({
    description:
      "Record the suggested categories in Zoho Books. Only call it after the user has said OK to the latest " +
      "suggestions in this chat.",
    inputSchema: z.object({}),
    execute: async () => {
      const conn = await findConnectionForUserOrg(ctx.userId, ctx.orgId);
      if (!conn) return NO_ZOHO;
      const batch = await loadBatch(ctx.orgId);
      if (!batch.length)
        return "There are no suggested categories to record. Suggest categories first.";
      const outcome = await recordCategories({
        orgId: ctx.orgId,
        conn,
        budgetMs: 150_000,
        sender: ctx.sender,
      });
      if (!outcome) return "There are no suggested categories to record.";
      logActivity({
        orgId: ctx.orgId,
        actor: ctx.actor,
        action: "tool:recordBankCategories",
        entityType: "bank_category_batch",
        entityRef: batch[0].batchId,
        input: {},
        output: {
          recorded: outcome.recorded,
          left: outcome.left,
          failed: outcome.failed.length,
          remaining: outcome.remaining,
        },
      }).catch(() => {});

      const dates = batch.map((l) => l.date).sort();
      const from = dates[0];
      const to = dates[dates.length - 1];
      const parts = [
        `Recorded ${outcome.recorded} line${outcome.recorded === 1 ? "" : "s"} in Zoho Books under their categories.`,
      ];
      if (outcome.left) {
        parts.push(
          `${outcome.left} client payment${outcome.left === 1 ? "" : "s"}, supplier bill${outcome.left === 1 ? "" : "s"} or refund${outcome.left === 1 ? "" : "s"} ${outcome.left === 1 ? "is" : "are"} left uncategorised in Zoho: client payments and bills to match with their invoices and bills in Zoho Books (Banking), refunds to record there with their GST. The P&L lists them by name.`,
        );
      }
      if (outcome.failed.length) {
        parts.push(
          `Zoho refused ${outcome.failed.length}: ${outcome.failed
            .slice(0, 8)
            .map((f) => `line ${f.lineNo} (${f.counterparty}): ${f.reason}`)
            .join("; ")}.`,
        );
      }
      if (outcome.notSure) {
        parts.push(
          `${outcome.notSure} line${outcome.notSure === 1 ? " has" : "s have"} no category yet, so ${outcome.notSure === 1 ? "it was" : "they were"} left out; ask the user what ${outcome.notSure === 1 ? "it is" : "they are"}.`,
        );
      }
      if (outcome.remaining) {
        parts.push(
          outcome.interrupted
            ? `Zoho Books stopped answering, so ${outcome.remaining} line${outcome.remaining === 1 ? " wasn't" : "s weren't"} recorded. The user can say "continue" in a few minutes.`
            : `${outcome.remaining} line${outcome.remaining === 1 ? " is" : "s are"} still to record; the user can say "continue".`,
        );
      }
      if (outcome.recorded || outcome.left) {
        parts.push("FinAI will file these counterparties the same way on the next statement.");
      }
      // A statement is one account's lines: its P&L leaves the other accounts out.
      const accounts = new Set(batch.map((l) => l.zohoAccountId));
      const account = accounts.size === 1 ? `, account "${batch[0].zohoAccountId}"` : "";
      parts.push(
        `Next, call getBankPnL with period "custom", from "${from}", to "${to}"${account}, and reply with what was ` +
          "recorded, then the money in, the money out and what it was spent on, by category.",
      );
      return parts.join(" ");
    },
  });
}
