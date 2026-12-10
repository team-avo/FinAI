import { tool } from "ai";
import { z } from "zod";
import { BANK_PERIODS, indiaDate, resolvePeriod } from "@/lib/bank/periods";
import { getBankPnL, latestBankTransactionDate } from "@/lib/bank/pnl";
import { formatBankPnLReport, NO_BANK_ACCOUNT_MESSAGE } from "@/lib/bank/report";
import { ensureBankData, getBankSyncState } from "@/lib/bank/sync";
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
});

export interface BankPnLToolContext {
  orgId: string;
  userId?: string;
  /** Activity log actor, e.g. "ai_whatsapp". */
  actor: string;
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

      const [pnl, previous, latest] = await Promise.all([
        getBankPnL(ctx.orgId, period.range),
        period.previous ? getBankPnL(ctx.orgId, period.previous.range) : undefined,
        latestBankTransactionDate(ctx.orgId),
      ]);

      logActivity({
        orgId: ctx.orgId,
        actor: ctx.actor,
        action: "tool:getBankPnL",
        entityType: "report",
        entityRef: `${period.range.from}..${period.range.to}`,
        input: { period: input.period },
        output: { moneyIn: pnl.moneyIn, moneyOut: pnl.moneyOut, net: pnl.net },
      }).catch(() => {});

      return formatBankPnLReport({
        period,
        pnl,
        previous,
        balances: state.balances,
        syncedAt: state.lastSyncedAt,
        latestTransaction: latest,
        staleReason,
      });
    },
  });
}
