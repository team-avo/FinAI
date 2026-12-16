import { tool } from "ai";
import { z } from "zod";
import { BANK_PERIODS, indiaDate, resolvePeriod } from "@/lib/bank/periods";
import { getBankPnL, latestBankTransactionDate } from "@/lib/bank/pnl";
import type { PnLChartInput } from "@/lib/bank/pnl-chart";
import {
  findBalanceAccount,
  formatBankPnLReport,
  NO_BANK_ACCOUNT_MESSAGE,
} from "@/lib/bank/report";
import { ensureBankData, getBankSyncState } from "@/lib/bank/sync";
import type { BankBalance } from "@/lib/db/schema";
import { logActivity } from "@/lib/trpc/routers/activity";
import { findConnectionForUserOrg } from "@/lib/zoho/auth";

export const getBankPnLParams = z.object({
  period: z
    .enum(BANK_PERIODS)
    .describe(
      "today; yesterday; this_week (Monday to today); last_week (Monday to Sunday); this_month (1st to today); " +
        "last_month; this_year (financial year from 1 April to today); custom (give from and to).",
    ),
  from: z.string().optional().describe("For custom: first day, YYYY-MM-DD."),
  to: z.string().optional().describe("For custom: last day, YYYY-MM-DD. Same as from for one day."),
  chart: z
    .boolean()
    .optional()
    .describe(
      "On WhatsApp, also send the user a picture of the P&L (totals and spending by category). Leave it on when " +
        "showing them a P&L; false for a quick follow-up figure.",
    ),
  account: z
    .string()
    .optional()
    .describe(
      "A bank or card account's name or id, to cover only that account (for example the account a statement " +
        "went into). Leave out for the whole business.",
    ),
});

export interface BankPnLToolContext {
  orgId: string;
  userId?: string;
  /** Activity log actor, e.g. "ai_whatsapp". */
  actor: string;
  /** On WhatsApp: sends the P&L into the chat as a picture. */
  sendChart?: (chart: PnLChartInput) => Promise<void>;
}

/**
 * The P&L from the business's bank transactions in Zoho Books, for a day, a
 * week, a month or the financial year. Reads Zoho only; changes nothing.
 */
export function buildGetBankPnL(ctx: BankPnLToolContext) {
  return tool({
    description:
      "Profit and loss from the business's bank transactions in Zoho Books: money in (by client), money out " +
      "(by category), net profit or loss, comparison with the period before, and bank balances. Use it for any " +
      "question about P&L, profit, income, spending, expenses or bank balance.",
    inputSchema: getBankPnLParams,
    execute: async (input: z.infer<typeof getBankPnLParams>) => {
      let period: ReturnType<typeof resolvePeriod>;
      try {
        period = resolvePeriod(input.period, indiaDate(), input);
      } catch (err) {
        return err instanceof RangeError ? err.message : "Couldn't work out those dates.";
      }

      const conn = await findConnectionForUserOrg(ctx.userId, ctx.orgId);
      if (!conn) {
        return "No Zoho Books connection for this business yet. Connect Zoho in Settings first.";
      }

      const earliest = period.previous?.range.from ?? period.range.from;
      let staleReason: string | undefined;
      let state = null;
      try {
        state = await ensureBankData(ctx.orgId, conn, earliest);
      } catch (err) {
        console.error("[bank-pnl] couldn't update bank data from Zoho:", err);
        state = await getBankSyncState(ctx.orgId);
        if (!state)
          return "Couldn't reach Zoho Books to read the bank transactions. Try again in a few minutes.";
        staleReason =
          "Zoho Books couldn't be reached just now, so this uses the last copy FinAI has.";
      }
      if (!state?.balances.length) return NO_BANK_ACCOUNT_MESSAGE;

      let account: BankBalance | undefined;
      if (input.account) {
        account = findBalanceAccount(state.balances, input.account) ?? undefined;
        if (!account) {
          return `No account matches "${input.account}". The accounts are: ${state.balances.map((b) => b.name).join("; ")}.`;
        }
      }
      const accountId = account?.accountId;

      const [pnl, previous, latest] = await Promise.all([
        getBankPnL(ctx.orgId, period.range, accountId),
        period.previous ? getBankPnL(ctx.orgId, period.previous.range, accountId) : undefined,
        latestBankTransactionDate(ctx.orgId),
      ]);

      logActivity({
        orgId: ctx.orgId,
        actor: ctx.actor,
        action: "tool:getBankPnL",
        entityType: "report",
        entityRef: `${period.range.from}..${period.range.to}`,
        input: { period: input.period, account: accountId },
        output: { moneyIn: pnl.moneyIn, moneyOut: pnl.moneyOut, net: pnl.net },
      }).catch(() => {});

      // The picture goes into the chat before the reply. It's extra: if it
      // can't be drawn or sent, the reply still carries every figure.
      let chartSent = false;
      if (ctx.sendChart && input.chart !== false && pnl.count > 0) {
        try {
          await ctx.sendChart({ pnl, periodLabel: period.label, accountName: account?.name });
          chartSent = true;
        } catch (err) {
          console.warn(
            "[bank-pnl] couldn't send the P&L picture:",
            err instanceof Error ? err.message : String(err),
          );
        }
      }

      const report = formatBankPnLReport({
        period,
        pnl,
        previous,
        balances: state.balances,
        syncedAt: state.lastSyncedAt,
        latestTransaction: latest,
        staleReason,
        account: account ? { id: account.accountId, name: account.name } : undefined,
      });
      return chartSent
        ? `${report}\n\nA picture of this P&L (money in, money out, net, and spending by category with each one's share) was just sent to the user in this chat, above your reply. Keep the reply short: the headline figures, what stands out, and anything they need to act on. Don't list every category again.`
        : report;
    },
  });
}
