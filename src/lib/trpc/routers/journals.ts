import { z } from "zod";
import { journalBalances, journalLinesFor, listJournals } from "@/lib/journals/portal";
import { protectedProcedure, router } from "../init";

/** The portal's Journals page: manual journal entries and the balances they move. */
export const journalsRouter = router({
  list: protectedProcedure.query(({ ctx }) => listJournals(ctx.userId, ctx.orgId)),

  lines: protectedProcedure
    .input(z.object({ id: z.string().min(1).max(64) }))
    .query(({ ctx, input }) => journalLinesFor(ctx.userId, ctx.orgId, input.id)),

  balances: protectedProcedure.query(({ ctx }) => journalBalances(ctx.userId, ctx.orgId)),
});
