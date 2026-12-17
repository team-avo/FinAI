import { z } from "zod";
import { draftJournal, journalDraftInput } from "@/lib/journals/drafts";
import {
  journalAccounts,
  journalBalances,
  journalLinesFor,
  listJournals,
} from "@/lib/journals/portal";
import { protectedProcedure, router } from "../init";

/** The portal's Journals page: manual journal entries and the balances they move. */
export const journalsRouter = router({
  list: protectedProcedure.query(({ ctx }) => listJournals(ctx.userId, ctx.orgId)),

  lines: protectedProcedure
    .input(z.object({ id: z.string().min(1).max(64) }))
    .query(({ ctx, input }) => journalLinesFor(ctx.userId, ctx.orgId, input.id)),

  balances: protectedProcedure.query(({ ctx }) => journalBalances(ctx.userId, ctx.orgId)),

  /** The chart of accounts the New journal form picks from. */
  accounts: protectedProcedure.query(({ ctx }) => journalAccounts(ctx.userId, ctx.orgId)),

  /**
   * Check a journal typed on the web and hold it as a pending `journal_entry`
   * approval, exactly as the WhatsApp journal tool does. Nothing reaches the
   * books here: the form's Post button approves it (approvals.approve), or it
   * waits in Approvals. Viewers can't call it (mutations are blocked for them).
   */
  draft: protectedProcedure
    .input(journalDraftInput)
    .mutation(({ ctx, input }) =>
      draftJournal(
        { orgId: ctx.orgId, userId: ctx.userId, whatsappTo: null, actor: `user:${ctx.userId}` },
        input,
      ),
    ),
});
