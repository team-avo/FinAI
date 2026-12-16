import { tool } from "ai";
import { z } from "zod";
import { describeBatch, suggestCategories } from "@/lib/bank/categorise";
import { formatDay, formatRange, indiaDate } from "@/lib/bank/periods";
import { importStatementUpload } from "@/lib/bank/statement-import";
import { findStatementUpload } from "@/lib/bank/statement-upload";
import { logActivity } from "@/lib/trpc/routers/activity";
import { findConnectionForUserOrg } from "@/lib/zoho/auth";
import { createZohoBankAccount, listZohoStatementAccounts } from "@/lib/zoho/bank";
import { ZohoApiError } from "@/lib/zoho/client";
import type { ZohoBankAccount } from "@/lib/zoho/types";
import { SHOW_SUGGESTIONS } from "./bank-categories";

export const importBankStatementParams = z.object({
  accountId: z
    .string()
    .optional()
    .describe("The Zoho Books bank account to import into, once the user has picked one."),
  uploadId: z
    .string()
    .optional()
    .describe(
      "Which statement, if the message gave an upload id. Leave out for the latest one sent.",
    ),
});

export interface BankStatementToolContext {
  orgId: string;
  /** The WhatsApp number that sent the statement. */
  sender?: string;
  userId?: string;
  actor: string;
}

function accountLabel(a: ZohoBankAccount): string {
  const last4 = (a.account_number ?? "").replace(/\D/g, "").slice(-4);
  return last4 ? `${a.account_name} (number ending ${last4})` : a.account_name;
}

/**
 * Import a statement the user sent on WhatsApp into Zoho Books. FinAI has
 * already read and checked the file; this puts its lines into the right bank
 * account in Zoho, leaving out lines Zoho already has.
 */
export function buildImportBankStatement(ctx: BankStatementToolContext) {
  return tool({
    description:
      "Import the bank or credit card statement the user sent on WhatsApp into Zoho Books, then refresh the " +
      "bank figures. Call it as soon as a statement arrives. If it asks which account, ask the user and call it " +
      "again with accountId.",
    inputSchema: importBankStatementParams,
    execute: async (input: z.infer<typeof importBankStatementParams>) => {
      const upload = await findStatementUpload({
        orgId: ctx.orgId,
        sender: ctx.sender,
        uploadId: input.uploadId,
      });
      if (!upload) {
        return "There's no statement waiting to be imported from this number. Ask the user to send the statement file (Excel, CSV or PDF).";
      }
      const conn = await findConnectionForUserOrg(ctx.userId, ctx.orgId);
      if (!conn) {
        return "No Zoho Books connection for this business yet. Connect Zoho in Settings first.";
      }

      const outcome = await importStatementUpload({
        orgId: ctx.orgId,
        conn,
        upload,
        accountId: input.accountId,
      });
      const range = formatRange({ from: upload.dateFrom, to: upload.dateTo });

      switch (outcome.kind) {
        case "no_accounts":
          return "Zoho Books has no bank or credit card account yet. Tell the user to add one in Zoho Books (Banking → Add Bank or Credit Card), then ask you to import the statement again.";
        case "busy":
          return "This statement is already being imported. Tell the user it'll be done in a moment.";
        case "already_imported": {
          const u = outcome.upload;
          return (
            `This statement (${range}) was already imported${u.importedAt ? ` on ${formatDay(indiaDate(u.importedAt))}` : ""}` +
            `${u.zohoAccountName ? ` into ${u.zohoAccountName}` : ""}. Nothing was added again. ` +
            `If the user wants its lines sorted into categories, call suggestBankCategories with from "${upload.dateFrom}", ` +
            `to "${upload.dateTo}"${u.zohoAccountId ? `, accountId "${u.zohoAccountId}"` : ""}. ` +
            `For figures, call getBankPnL with period "custom", from "${upload.dateFrom}", to "${upload.dateTo}".`
          );
        }
        case "choose_account":
          return [
            outcome.unknownId ? "That accountId isn't one of the accounts below." : "",
            `FinAI needs to know which Zoho Books account this statement (${range}` +
              `${upload.accountLast4 ? `, account number ending ${upload.accountLast4}` : ""}) goes into. ` +
              "If the user has already named one of these accounts, call importBankStatement again now with its " +
              "accountId. If they named an account that isn't listed, offer to add it with addBankAccount and wait " +
              "for their yes. Otherwise ask which account it's for, listing these by name only. Never guess.",
            ...outcome.accounts.map((a) => `- ${accountLabel(a)}: accountId ${a.account_id}`),
          ]
            .filter(Boolean)
            .join("\n");
        case "imported": {
          logActivity({
            orgId: ctx.orgId,
            actor: ctx.actor,
            action: "tool:importBankStatement",
            entityType: "bank_statement",
            entityRef: upload.id,
            input: {
              accountId: outcome.account.account_id,
              from: upload.dateFrom,
              to: upload.dateTo,
            },
            output: { imported: outcome.imported, skipped: outcome.skipped },
          }).catch(() => {});
          const added =
            outcome.imported > 0
              ? `Imported ${outcome.imported} new transaction${outcome.imported === 1 ? "" : "s"} for ${range} into ${accountLabel(outcome.account)} in Zoho Books.`
              : `Every transaction in this statement (${range}) was already in ${accountLabel(outcome.account)} in Zoho Books, so nothing new was added.`;
          const skipped =
            outcome.imported > 0 && outcome.skipped > 0
              ? ` ${outcome.skipped} ${outcome.skipped === 1 ? "was" : "were"} already there and left out, so nothing is counted twice.`
              : "";
          if (outcome.syncFailed) {
            return (
              `${added}${skipped} FinAI couldn't refresh its copy just now, so it can't sort the lines into ` +
              "categories yet. Tell the user, and suggest asking again in a few minutes."
            );
          }
          // New lines arrive uncategorised: suggest categories straight away.
          let sorting: string;
          try {
            const suggested = await suggestCategories({
              orgId: ctx.orgId,
              conn,
              range: { from: upload.dateFrom, to: upload.dateTo },
              accountId: outcome.account.account_id,
            });
            sorting =
              suggested.kind === "suggested"
                ? `Suggested categories (nothing is recorded in Zoho yet):\n${describeBatch(suggested.lines)}\n\n` +
                  `Reply with the import result first. Then: ${SHOW_SUGGESTIONS}`
                : "Every line in this statement is already categorised in Zoho Books. Reply with the import " +
                  `result, then call getBankPnL with period "custom", from "${upload.dateFrom}", to "${upload.dateTo}".`;
          } catch (err) {
            console.error("[importBankStatement] couldn't suggest categories:", err);
            sorting =
              "FinAI couldn't suggest categories just now. Reply with the import result and say you'll " +
              `sort the lines when asked (suggestBankCategories, from "${upload.dateFrom}", to "${upload.dateTo}").`;
          }
          return `${added}${skipped}\n\n${sorting}`;
        }
      }
    },
  });
}

export const addBankAccountParams = z.object({
  name: z
    .string()
    .min(2)
    .max(100)
    .describe('The account\'s name as the user wants it, e.g. "HDFC Current Account".'),
  type: z.enum(["bank", "credit_card"]),
  accountNumberLast4: z
    .string()
    .regex(/^\d{4}$/)
    .optional()
    .describe("Last four digits of the account or card number, from the statement or the user."),
  bankName: z.string().max(100).optional(),
});

/**
 * Add a bank or credit card account in Zoho Books, for a statement whose
 * account isn't there yet. Only after the user has said yes.
 */
export function buildAddBankAccount(ctx: BankStatementToolContext) {
  return tool({
    description:
      "Add a bank or credit card account in Zoho Books, so a statement can be imported into it. Only call it " +
      "after the user has agreed to add that account by name. Then import the statement into it.",
    inputSchema: addBankAccountParams,
    execute: async (input: z.infer<typeof addBankAccountParams>) => {
      const conn = await findConnectionForUserOrg(ctx.userId, ctx.orgId);
      if (!conn) {
        return "No Zoho Books connection for this business yet. Connect Zoho in Settings first.";
      }
      const existing = (await listZohoStatementAccounts(conn)).find(
        (a) => a.account_name.trim().toLowerCase() === input.name.trim().toLowerCase(),
      );
      if (existing) {
        return `Zoho Books already has an account called ${existing.account_name} (accountId ${existing.account_id}). Use that one.`;
      }
      let account: ZohoBankAccount;
      try {
        account = await createZohoBankAccount(conn, {
          name: input.name.trim(),
          type: input.type,
          last4: input.accountNumberLast4,
          bankName: input.bankName?.trim() || undefined,
        });
      } catch (err) {
        if (err instanceof ZohoApiError && err.status < 500 && err.reason) {
          return `Zoho Books didn't add the account: ${err.reason}`;
        }
        throw err;
      }
      logActivity({
        orgId: ctx.orgId,
        actor: ctx.actor,
        action: "tool:addBankAccount",
        entityType: "zoho_bank_account",
        entityRef: account.account_id,
        input,
        output: { accountId: account.account_id },
      }).catch(() => {});
      return `Added ${accountLabel(account)} to Zoho Books (accountId ${account.account_id}). Now call importBankStatement with this accountId.`;
    },
  });
}
