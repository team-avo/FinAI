import { tool } from "ai";
import { z } from "zod";
import { formatDay, formatRange, indiaDate } from "@/lib/bank/periods";
import { importStatementUpload } from "@/lib/bank/statement-import";
import { findStatementUpload } from "@/lib/bank/statement-upload";
import { logActivity } from "@/lib/trpc/routers/activity";
import { findConnectionForUserOrg } from "@/lib/zoho/auth";
import type { ZohoBankAccount } from "@/lib/zoho/types";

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
            `If the user wants figures, call getBankPnL with period "custom", from "${upload.dateFrom}", to "${upload.dateTo}".`
          );
        }
        case "choose_account":
          return [
            outcome.unknownId ? "That accountId isn't one of the accounts below." : "",
            `This statement (${range}) could go into more than one Zoho Books account. If the user has already ` +
              "named one of these, call importBankStatement again now with its accountId. Otherwise ask which one, " +
              "listing them by name only. Never guess.",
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
          const lag = outcome.syncFailed
            ? " FinAI couldn't refresh its copy just now, so the P&L may not include them for a few hours."
            : "";
          return (
            `${added}${skipped}${lag} New lines arrive uncategorised; they're sorted into categories in Zoho Books (Banking). ` +
            `Next, call getBankPnL with period "custom", from "${upload.dateFrom}", to "${upload.dateTo}", ` +
            "and reply with this import result followed by the P&L."
          );
        }
      }
    },
  });
}
