import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { checkInvoiceBounces } from "@/lib/approvals/bounces";
import {
  executeApproval,
  parseInvoiceSendPayload,
  voidApprovalInvoice,
} from "@/lib/approvals/execute";
import {
  MAX_INVOICE_LINES,
  resolveInvoiceEdit,
  resolveInvoiceLines,
} from "@/lib/approvals/invoice-edit";
import { APPROVALS_PAGE_TYPES } from "@/lib/approvals/page-types";
import { isAlreadySent } from "@/lib/approvals/send-invoice";
import { applyBillEdit, billEditSchema } from "@/lib/bills/edit";
import type { BillPayload } from "@/lib/bills/payload";
import { parseBillPayload } from "@/lib/bills/record";
import { db } from "@/lib/db/client";
import { approvalQueue, organizations } from "@/lib/db/schema";
import {
  type JournalPayload,
  journalDraftInput,
  journalPayload,
  markJournalPosted,
  matchJournal,
  type PostedJournal,
} from "@/lib/journals/drafts";
import { ledgerForDraft } from "@/lib/journals/ledger";
import { getFreshConnection } from "@/lib/zoho/auth";
import { chooseGstTax } from "@/lib/zoho/gst";
import {
  type DraftInvoiceLine,
  getZohoContact,
  getZohoInvoice,
  getZohoOrganisationState,
  listZohoCustomers,
  listZohoTaxes,
  updateZohoDraftInvoice,
} from "@/lib/zoho/invoices";
import { protectedProcedure, router } from "../init";
import { logActivity } from "./activity";

// Execution lives in @/lib/approvals/execute so the WhatsApp approval resolver
// and this router act on a queued item identically. The approve mutation only
// claims rows whose orgId matches ctx.orgId, keeping org consistent.

type ApprovalRow = typeof approvalQueue.$inferSelect;

/** How the page names each kind of draft, and what approving it does. */
const DRAFT_WORDS: Record<string, { name: string; notDone: string; check: string }> = {
  invoice_send: { name: "invoice", notDone: "it wasn't sent", check: "the updated PDF" },
  journal_entry: { name: "journal entry", notDone: "it wasn't posted", check: "the entry" },
  bill_record: { name: "bill", notDone: "it wasn't added to Zoho", check: "the bill" },
};

const editedOf = (payload: unknown) =>
  (payload as { lastEditedAt?: string } | null)?.lastEditedAt ?? "";

/** A pending draft of this org, to edit. */
async function pendingDraft(orgId: string, id: string, type: string): Promise<ApprovalRow> {
  const [row] = await db
    .select()
    .from(approvalQueue)
    .where(
      and(
        eq(approvalQueue.id, id),
        eq(approvalQueue.orgId, orgId),
        eq(approvalQueue.status, "pending"),
      ),
    )
    .limit(1);
  const words = DRAFT_WORDS[type];
  if (!row) throw new Error(`This ${words.name} is no longer pending, so it can't be edited.`);
  if (row.type !== type) throw new Error(`This isn't a ${words.name}.`);
  return row;
}

/**
 * Save an edited draft, only if nobody approved, rejected or edited it since it
 * was read, so one person's edit never quietly replaces another's.
 */
async function saveDraft(row: ApprovalRow, payload: Record<string, unknown>) {
  const [saved] = await db
    .update(approvalQueue)
    .set({ payload: { ...payload, lastEditedAt: new Date().toISOString() } as never })
    .where(
      and(
        eq(approvalQueue.id, row.id),
        eq(approvalQueue.orgId, row.orgId),
        eq(approvalQueue.status, "pending"),
        sql`coalesce(${approvalQueue.payload}->>'lastEditedAt', '') = ${editedOf(row.payload)}`,
      ),
    )
    .returning();
  if (!saved) {
    throw new Error(
      `Someone else approved, rejected or changed this ${DRAFT_WORDS[row.type].name} while you were editing. Cancel to see the latest version.`,
    );
  }
  return saved;
}

export const approvalsRouter = router({
  list: protectedProcedure
    .input(
      z
        .object({
          status: z.enum(["pending", "approved", "rejected", "edited", "all"]).default("pending"),
          limit: z.number().min(1).max(100).default(50),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      // V1-only: the Approvals surface shows invoice drafts, vendor invoices
      // forwarded by email and journal entries drafted on WhatsApp. Legacy approval types (receipt_categorize /
      // expense_record / large_categorize) are never surfaced here.
      const conditions = [
        eq(approvalQueue.orgId, ctx.orgId),
        inArray(approvalQueue.type, APPROVALS_PAGE_TYPES),
      ];
      if (input?.status === "approved") {
        // Approved after an edit made in the approve call itself: still approved.
        conditions.push(inArray(approvalQueue.status, ["approved", "edited"]));
      } else if (input?.status && input.status !== "all") {
        conditions.push(eq(approvalQueue.status, input.status));
      }
      return db
        .select()
        .from(approvalQueue)
        .where(and(...conditions))
        .orderBy(desc(approvalQueue.createdAt))
        .limit(input?.limit ?? 50);
    }),

  /**
   * Approved invoices whose email bounced, checked against Zoho each time. The
   * Approvals page polls this, since a bounce arrives a minute or so after sending.
   */
  bounces: protectedProcedure.query(({ ctx }) => checkInvoiceBounces(ctx.orgId)),

  pendingCount: protectedProcedure.query(async ({ ctx }) => {
    const rows = await db
      .select({ id: approvalQueue.id })
      .from(approvalQueue)
      .where(
        and(
          eq(approvalQueue.orgId, ctx.orgId),
          inArray(approvalQueue.type, APPROVALS_PAGE_TYPES),
          eq(approvalQueue.status, "pending"),
        ),
      );
    return rows.length;
  }),

  approve: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        editedPayload: z.record(z.string(), z.unknown()).optional(),
        /**
         * The `lastEditedAt` of the draft the approver was looking at ("" if it
         * was never edited). When given, a newer edit blocks the approval, so
         * nobody can send or post a version they haven't seen.
         */
        seenEditedAt: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const newStatus = input.editedPayload ? ("edited" as const) : ("approved" as const);

      // Atomically claim the item: only the first caller to move it out of
      // "pending" proceeds to post, so a double-click or retried request can
      // never post the same expense to the ledger twice.
      const [claimed] = await db
        .update(approvalQueue)
        .set({
          status: newStatus,
          reviewedBy: ctx.userId,
          reviewedAt: new Date(),
          ...(input.editedPayload ? { payload: input.editedPayload as never } : {}),
        })
        .where(
          and(
            eq(approvalQueue.id, input.id),
            eq(approvalQueue.orgId, ctx.orgId),
            eq(approvalQueue.status, "pending"),
            input.seenEditedAt !== undefined
              ? sql`coalesce(${approvalQueue.payload}->>'lastEditedAt', '') = ${input.seenEditedAt}`
              : undefined,
          ),
        )
        .returning();

      if (!claimed) {
        // Already processed (or not found) — idempotent no-op; never re-post.
        const [existing] = await db
          .select()
          .from(approvalQueue)
          .where(and(eq(approvalQueue.id, input.id), eq(approvalQueue.orgId, ctx.orgId)));
        if (!existing) throw new Error("Approval not found");
        if (existing.status === "pending") {
          const words = DRAFT_WORDS[existing.type] ?? DRAFT_WORDS.invoice_send;
          throw new Error(
            `This ${words.name} was edited after you opened it, so ${words.notDone}. Check ${words.check}, then approve again.`,
          );
        }
        return { ...existing, posted: null };
      }

      // Actually execute the queued action so it reaches the ledger.
      let posted: unknown = null;
      try {
        posted = await executeApproval(claimed);
        if (claimed.type === "journal_entry" && posted) {
          // Approved here rather than with a YES on WhatsApp: note the journal's
          // id all the same, so the Journals page marks it as FinAI's.
          await markJournalPosted(claimed, posted as PostedJournal).catch((err) =>
            console.error("[approvals] couldn't note the posted journal:", err),
          );
        }
      } catch (err) {
        // Posting failed — roll the claim back to "pending" so it stays
        // actionable and the invariant "approved ⇒ posted" holds.
        await db
          .update(approvalQueue)
          .set({ status: "pending", reviewedBy: null, reviewedAt: null })
          .where(eq(approvalQueue.id, input.id));
        await logActivity({
          orgId: ctx.orgId,
          actor: `user:${ctx.userId}`,
          action: "approval:post_failed",
          entityType: "approval",
          entityRef: input.id,
          input: { approvalId: input.id },
          output: { error: err instanceof Error ? err.message : String(err) },
          success: false,
        }).catch(() => {});
        throw err;
      }

      await logActivity({
        orgId: ctx.orgId,
        actor: `user:${ctx.userId}`,
        action: `approval:${claimed.status}`,
        entityType: "approval",
        entityRef: input.id,
        input: { approvalId: input.id },
        output: { status: claimed.status, posted: posted ?? undefined },
      }).catch(() => {});

      return { ...claimed, posted };
    }),

  reject: protectedProcedure
    .input(z.object({ id: z.string(), reason: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      const [row] = await db
        .update(approvalQueue)
        .set({ status: "rejected", reviewedBy: ctx.userId, reviewedAt: new Date() })
        .where(
          and(
            eq(approvalQueue.id, input.id),
            eq(approvalQueue.orgId, ctx.orgId),
            eq(approvalQueue.status, "pending"),
          ),
        )
        .returning();

      if (!row) {
        // Already approved/posted or already rejected — don't desync; return as-is.
        const [existing] = await db
          .select()
          .from(approvalQueue)
          .where(and(eq(approvalQueue.id, input.id), eq(approvalQueue.orgId, ctx.orgId)));
        if (!existing) throw new Error("Approval not found");
        return existing;
      }

      // Void the Zoho draft on rejection so cancelled invoices don't linger.
      // Best-effort — the decision is already recorded; a stray draft is non-critical.
      await voidApprovalInvoice(row).catch((err) => {
        logActivity({
          orgId: ctx.orgId,
          actor: `user:${ctx.userId}`,
          action: "approval:void_failed",
          entityType: "approval",
          entityRef: input.id,
          output: { error: err instanceof Error ? err.message : String(err) },
          success: false,
        }).catch(() => {});
      });

      await logActivity({
        orgId: ctx.orgId,
        actor: `user:${ctx.userId}`,
        action: "approval:rejected",
        entityType: "approval",
        entityRef: input.id,
        input: { reason: input.reason },
        output: { status: "rejected" },
        success: false,
      });

      return row;
    }),

  // Edit a pending invoice_send draft in place (client / amount / description),
  // re-drawing the real Zoho draft. Keeps the row PENDING so the existing
  // approve→email path still applies.
  //
  // The row stays locked from the first read until the new payload is saved.
  // Approve, reject and other edits (from any tab, user or WhatsApp) wait for it,
  // so an invoice can never be emailed while Zoho and the stored client disagree.
  /**
   * The draft invoice's lines as Zoho has them now, for the Approvals page's
   * editor: what each line says, its quantity, rate and GST.
   */
  invoiceDraft: protectedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const row = await pendingDraft(ctx.orgId, input.id, "invoice_send");
      const payload = parseInvoiceSendPayload(row);
      const conn = await getFreshConnection(payload.zohoConnectionId);
      const live = await getZohoInvoice(conn, payload.zohoInvoiceId);
      if (isAlreadySent(live)) {
        throw new Error("This invoice was already sent from Zoho, so it can't be edited here.");
      }
      return {
        isInclusiveTax: Boolean(live.is_inclusive_tax),
        lines: (live.line_items ?? []).map((l) => ({
          lineItemId: l.line_item_id ?? null,
          name: l.name ?? l.description ?? "",
          description: l.name ? (l.description ?? "") : "",
          quantity: l.quantity ?? 1,
          rate: l.rate ?? 0,
          tax: l.tax_name ?? (l.tax_percentage != null ? `GST ${l.tax_percentage}%` : null),
        })),
      };
    }),

  editInvoice: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        customerId: z.string().optional(),
        amount: z.number().positive().optional(),
        description: z.string().optional(),
        /** Every line the invoice should have; a line left out is deleted. */
        lines: z
          .array(
            z.object({
              lineItemId: z.string().optional(),
              name: z.string().max(200),
              description: z.string().max(2000).optional(),
              quantity: z.number(),
              rate: z.number(),
            }),
          )
          .max(MAX_INVOICE_LINES)
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const hasEdit =
        input.customerId !== undefined ||
        input.amount !== undefined ||
        input.description !== undefined ||
        input.lines !== undefined;
      if (!hasEdit)
        throw new Error("Nothing to change — provide a client, amount, or description.");

      const { saved, newPayload } = await db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(approvalQueue)
          .where(
            and(
              eq(approvalQueue.id, input.id),
              eq(approvalQueue.orgId, ctx.orgId),
              eq(approvalQueue.status, "pending"),
            ),
          )
          .for("update");
        if (!row) throw new Error("This invoice is no longer pending — it can't be edited.");
        if (row.type !== "invoice_send") throw new Error("Only invoices can be edited this way.");

        const payload = parseInvoiceSendPayload(row);
        const conn = await getFreshConnection(payload.zohoConnectionId);

        // Always read the live draft: it gives the current pre-tax line rate (so a
        // description-only edit never resends the tax-inclusive total as the rate)
        // and the description for legacy rows that don't carry one on the payload.
        const live = await getZohoInvoice(conn, payload.zohoInvoiceId);
        if (isAlreadySent(live)) {
          throw new Error("This invoice was already sent from Zoho, so it can't be edited here.");
        }
        const customerChanged =
          input.customerId !== undefined && input.customerId !== payload.customerId;
        const customerId = input.customerId ?? payload.customerId ?? "";
        let lines: DraftInvoiceLine[];
        let description: string;
        if (input.lines) {
          ({ lines, description } = resolveInvoiceLines(input.lines, live.line_items ?? []));
        } else {
          const baseRate = live.line_items?.[0]?.rate;
          const fallbackDescription =
            live.line_items?.[0]?.name ?? live.line_items?.[0]?.description;
          if (input.amount === undefined && baseRate === undefined) {
            throw new Error(
              "Couldn't read the invoice's current amount from Zoho — set the amount to edit it.",
            );
          }
          const resolved = resolveInvoiceEdit({
            payload,
            input: { ...input, amount: input.amount ?? baseRate },
            fallbackDescription,
          });
          description = resolved.description;
          lines = [{ ...resolved.line, taxId: live.line_items?.[0]?.tax_id || undefined }];
        }

        // If the client changed, re-resolve its name/email from the org's contacts.
        let customerName = payload.customerName;
        let customerEmail = payload.customerEmail ?? null;
        if (customerChanged) {
          const contacts = await listZohoCustomers(conn);
          const picked = contacts.find((c) => c.contact_id === customerId);
          if (!picked) throw new Error("That client isn't in Zoho Books. Pick one from the list.");
          customerName = picked.contact_name;
          customerEmail = picked.email ?? null;
        }

        // Keep each line's GST. A new client in another state switches it
        // between CGST + SGST and IGST at the same rate.
        if (customerChanged && lines.some((l) => l.taxId)) {
          const [taxes, client, businessState] = await Promise.all([
            listZohoTaxes(conn),
            getZohoContact(conn, customerId),
            getZohoOrganisationState(conn),
          ]);
          const swap = new Map<string, string | undefined>();
          for (const taxId of new Set(lines.map((l) => l.taxId).filter(Boolean) as string[])) {
            const current = taxes.find((t) => t.tax_id === taxId);
            const gst = chooseGstTax({
              taxes,
              rate: current?.tax_percentage ?? 18,
              mode: "extra",
              overseas: client.gst_treatment === "overseas",
              clientState: client.place_of_contact ?? client.billing_address?.state,
              businessState,
            });
            if (!gst.ok) throw new Error(gst.error);
            swap.set(taxId, gst.taxId);
          }
          lines = lines.map((l) => (l.taxId ? { ...l, taxId: swap.get(l.taxId) } : l));
        }

        const updated = await updateZohoDraftInvoice(conn, payload.zohoInvoiceId, {
          customerId: customerChanged ? customerId : undefined,
          lines,
        });

        const itemsTotal = lines.reduce((sum, l) => sum + l.rate * (l.quantity ?? 1), 0);
        const newPayload = {
          ...payload,
          customerId,
          customerName,
          customerEmail,
          description,
          amount: updated.sub_total ?? itemsTotal,
          total: updated.total ?? itemsTotal,
          lastEditedAt: new Date().toISOString(),
        };

        const [saved] = await tx
          .update(approvalQueue)
          .set({ payload: newPayload as never })
          .where(eq(approvalQueue.id, row.id))
          .returning();
        return { saved, newPayload };
      });

      await logActivity({
        orgId: ctx.orgId,
        actor: `user:${ctx.userId}`,
        action: "approval:invoice_edited",
        entityType: "approval",
        entityRef: input.id,
        input: {
          customerId: input.customerId,
          amount: input.amount,
          description: input.description,
          lines: input.lines?.length,
        },
        output: { invoiceNumber: newPayload.invoiceNumber, total: newPayload.total },
      }).catch(() => {});

      return saved;
    }),

  /**
   * Edit a journal entry waiting for approval: its date, narration, reference
   * and lines. The entry is checked and its accounts matched exactly as a new
   * draft is, in the books it was drafted for, then saved in place, so Approve
   * here or a YES on WhatsApp posts the edited version.
   */
  editJournal: protectedProcedure
    .input(z.object({ id: z.string(), entry: journalDraftInput }))
    .mutation(async ({ ctx, input }) => {
      const row = await pendingDraft(ctx.orgId, input.id, "journal_entry");
      const current = journalPayload.parse(row.payload);
      const ledger = await ledgerForDraft(ctx.orgId, current);
      const matched = await matchJournal(ledger, input.entry);
      if (matched.status !== "matched") return matched;

      const edited: JournalPayload = {
        ...current,
        date: input.entry.date ?? current.date,
        narration: input.entry.narration.trim(),
        reference: input.entry.reference?.trim() || undefined,
        lines: matched.lines,
      };
      await saveDraft(row, { ...(row.payload as Record<string, unknown>), ...edited });

      await logActivity({
        orgId: ctx.orgId,
        actor: `user:${ctx.userId}`,
        action: "approval:journal_edited",
        entityType: "approval",
        entityRef: input.id,
        input: { narration: edited.narration, lines: edited.lines.length },
        output: { postsTo: ledger.label },
      }).catch(() => {});

      return { status: "saved" as const, warnings: matched.warnings };
    }),

  /**
   * Correct a vendor invoice forwarded by email before it goes into Zoho as a
   * bill: the vendor, its GSTIN, the invoice number and dates, the expense
   * account and the items. GST and the total are worked out again when the
   * items change, and the invoice's checks run again.
   */
  editBill: protectedProcedure
    .input(z.object({ id: z.string(), invoice: billEditSchema }))
    .mutation(async ({ ctx, input }) => {
      const row = await pendingDraft(ctx.orgId, input.id, "bill_record");
      const current = parseBillPayload(row);
      const [org] = await db
        .select({
          gstin: organizations.gstin,
          stateCode: organizations.stateCode,
          state: organizations.state,
        })
        .from(organizations)
        .where(eq(organizations.id, ctx.orgId))
        .limit(1);
      const { invoice, check } = applyBillEdit(current.invoice, input.invoice, {
        gstin: org?.gstin,
        state: org?.stateCode ?? org?.state,
      });
      if (check.blocking.length) throw new Error(check.blocking.join(" "));

      const edited: Partial<BillPayload> = {
        invoice,
        warnings: check.warnings,
        interState: check.interState,
      };
      await saveDraft(row, { ...(row.payload as Record<string, unknown>), ...edited });

      await logActivity({
        orgId: ctx.orgId,
        actor: `user:${ctx.userId}`,
        action: "approval:bill_edited",
        entityType: "approval",
        entityRef: input.id,
        input: { vendorName: invoice.vendorName, invoiceNumber: invoice.invoiceNumber },
        output: { total: invoice.total, warnings: check.warnings.length },
      }).catch(() => {});

      return { warnings: check.warnings, total: invoice.total };
    }),
});
