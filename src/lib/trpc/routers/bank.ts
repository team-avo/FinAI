import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { bankAccounts } from "@/lib/db/schema";
import { z } from "zod";
import { BANK_PAGE_PERIODS, bankOverview, syncBank } from "@/lib/bank/portal";
import { router, protectedProcedure } from "../init";
import { getBankProvider } from "@/lib/bank/provider";
import { forecastCash } from "@/lib/accounting/reports/cash-forecast";
import { logActivity } from "./activity";

export const bankRouter = router({
  /** The portal's Bank page, from FinAI's copy of the bank data. */
  overview: protectedProcedure
    .input(
      z.object({
        period: z.enum(BANK_PAGE_PERIODS).default("this_month"),
        accountId: z.string().max(64).nullish(),
      }),
    )
    .query(({ ctx, input }) => bankOverview(ctx.userId, ctx.orgId, input.period, input.accountId)),

  /** Bring FinAI's copy of the bank transactions up to date from Zoho Books. */
  sync: protectedProcedure
    .input(z.object({ period: z.enum(BANK_PAGE_PERIODS).default("this_month") }))
    .mutation(({ ctx, input }) => syncBank(ctx.userId, ctx.orgId, input.period)),

  status: protectedProcedure.query(async ({ ctx }) => {
    const [acct] = await db
      .select()
      .from(bankAccounts)
      .where(and(eq(bankAccounts.orgId, ctx.orgId), eq(bankAccounts.connected, true)))
      .limit(1);
    return { connected: !!acct, displayName: acct?.displayName ?? null };
  }),

  // Connect a bank. Sandbox today; a real Account Aggregator consent flow slots
  // in behind the same provider interface later.
  connect: protectedProcedure.mutation(async ({ ctx }) => {
    const snap = await getBankProvider("sandbox").fetchSnapshot();
    await db.delete(bankAccounts).where(eq(bankAccounts.orgId, ctx.orgId));
    await db.insert(bankAccounts).values({
      orgId: ctx.orgId,
      provider: "sandbox",
      displayName: snap.displayName,
      balance: String(snap.balance),
      asOf: snap.asOf,
      connected: true,
    });
    await logActivity({
      orgId: ctx.orgId,
      actor: `user:${ctx.userId}`,
      action: "bank:connect",
      entityType: "bank_account",
      entityRef: snap.displayName,
      output: { provider: "sandbox" },
    }).catch(() => {});
    return { connected: true, displayName: snap.displayName };
  }),

  disconnect: protectedProcedure.mutation(async ({ ctx }) => {
    await db.delete(bankAccounts).where(eq(bankAccounts.orgId, ctx.orgId));
    return { connected: false };
  }),

  forecast: protectedProcedure.query(async ({ ctx }) => {
    return forecastCash(ctx.orgId);
  }),
});
