import { tool } from "ai";
import { z } from "zod";
import { type AccountGroup, matchAccount, naturalBalance } from "@/lib/journals/accounts";
import {
  draftJournal,
  type JournalContext,
  journalDraftInput,
  showBalance,
} from "@/lib/journals/drafts";
import { ledgerForOrg } from "@/lib/journals/ledger";

/**
 * Journal entries by chat: look up accounts, draft an entry for the user's YES,
 * and read an account's balance ("how much is left in my Rapido wallet?").
 * Built per message for allow-listed WhatsApp senders.
 */

const GROUPS = ["asset", "liability", "equity", "income", "expense"] as const;

const listAccountsInput = z.object({
  group: z.enum(GROUPS).optional().describe("Only accounts of this kind."),
  search: z.string().optional().describe("Only accounts whose name contains this text."),
});

const balanceInput = z.object({
  account: z.string().describe("The account's name, e.g. 'Rapido Wallet'."),
});

export function buildJournalTools(ctx: JournalContext) {
  return {
    listAccounts: tool({
      description:
        "List the business's chart of accounts (from Zoho Books when connected, else FinAI's books), to pick exact account names for a journal entry.",
      inputSchema: listAccountsInput,
      execute: async (input: z.infer<typeof listAccountsInput>) => {
        const ledger = await ledgerForOrg(ctx.orgId, ctx.userId);
        const search = input.search?.trim().toLowerCase();
        const accounts = (await ledger.listAccounts())
          .filter((a) => !input.group || a.group === input.group)
          .filter((a) => !search || a.name.toLowerCase().includes(search))
          .sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
        // Bank and cash accounts get their own list: they're what money is
        // usually paid from, and the names stay exact for draftJournalEntry.
        const grouped: Partial<Record<AccountGroup | "bank_and_cash", string[]>> = {};
        for (const a of accounts.slice(0, 150)) {
          const key = a.isCashOrBank ? "bank_and_cash" : a.group;
          const list = grouped[key] ?? [];
          list.push(a.name);
          grouped[key] = list;
        }
        return {
          books: ledger.label,
          accounts: grouped,
          ...(accounts.length > 150
            ? { note: `Showing 150 of ${accounts.length}. Search to narrow it.` }
            : {}),
        };
      },
    }),

    draftJournalEntry: tool({
      description:
        "Draft a journal entry (debits and credits) and hold it for the user's YES. Checks that debits equal credits, matches the accounts, and returns the entry with each account's balance before and after. Nothing is posted until the user replies YES.",
      inputSchema: journalDraftInput,
      execute: async (input: z.infer<typeof journalDraftInput>) => draftJournal(ctx, input),
    }),

    getAccountBalance: tool({
      description:
        "The current balance of one account, e.g. how much is left in a wallet or advance, or how much a loan stands at.",
      inputSchema: balanceInput,
      execute: async (input: z.infer<typeof balanceInput>) => {
        const ledger = await ledgerForOrg(ctx.orgId, ctx.userId);
        const match = matchAccount(input.account, await ledger.listAccounts());
        if (match.kind !== "found") {
          const options = match.kind === "ambiguous" ? match.options : match.suggestions;
          return {
            found: false,
            message: `No account named "${input.account}".`,
            options: options.map((o) => o.name),
          };
        }
        const a = match.account;
        const balance = naturalBalance(a.group, await ledger.debitMinusCredit(a));
        return {
          found: true,
          account: a.name,
          balance: showBalance(a.group, balance),
          books: ledger.label,
          ...(a.isCashOrBank && ledger.kind === "finai"
            ? {
                note: "FinAI's books only count the payments recorded in FinAI, so this isn't the bank's real balance.",
              }
            : {}),
        };
      },
    }),
  };
}
