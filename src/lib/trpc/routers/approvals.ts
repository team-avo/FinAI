import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { checkInvoiceBounces } from "@/lib/approvals/bounces";
import {
  executeApproval,
  parseInvoiceSendPayload,
  voidApprovalInvoice,
} from "@/lib/approvals/execute";
import { resolveInvoiceEdit } from "@/lib/approvals/invoice-edit";
import { isAlreadySent } from "@/lib/approvals/send-invoice";
import { db } from "@/lib/db/client";
import { approvalQueue } from "@/lib/db/schema";
import { markJournalPosted, type PostedJournal } from "@/lib/journals/drafts";
import { getFreshConnection } from "@/lib/zoho/auth";
import { chooseGstTax } from "@/lib/zoho/gst";
import {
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

/** The approval types the Approvals page shows and counts. */
const APPROVALS_PAGE_TYPES = ["invoice_send", "bill_record", "journal_entry"] as const;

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
      if (input?.status && input.status !== "all") {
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
         * The `lastEditedAt` of the invoice the approver was looking at ("" if it
         * was never edited). When given, a newer edit blocks the approval, so
         * nobody can send a version they haven't seen.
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
          throw new Error(
            "This invoice was edited after you opened it, so it wasn't sent. Check the updated PDF, then approve again.",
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
  editInvoice: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        customerId: z.string().optional(),
        amount: z.number().positive().optional(),
        description: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const hasEdit =
        input.customerId !== undefined ||
        input.amount !== undefined ||
        input.description !== undefined;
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
        const baseRate = live.line_items?.[0]?.rate;
        const fallbackDescription = live.line_items?.[0]?.name ?? live.line_items?.[0]?.description;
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

        // If the client changed, re-resolve its name/email from the org's contacts.
        let customerName = payload.customerName;
        let customerEmail = payload.customerEmail ?? null;
        if (resolved.customerChanged) {
          const contacts = await listZohoCustomers(conn);
          const picked = contacts.find((c) => c.contact_id === resolved.customerId);
          if (!picked) throw new Error("That client isn't in Zoho Books. Pick one from the list.");
          customerName = picked.contact_name;
          customerEmail = picked.email ?? null;
        }

        // Keep the line's GST. A new client in another state switches it between
        // CGST + SGST and IGST at the same rate.
        let taxId = live.line_items?.[0]?.tax_id || undefined;
        if (taxId && resolved.customerChanged) {
          const [taxes, client, businessState] = await Promise.all([
            listZohoTaxes(conn),
            getZohoContact(conn, resolved.customerId),
            getZohoOrganisationState(conn),
          ]);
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
          taxId = gst.taxId;
        }

        const updated = await updateZohoDraftInvoice(conn, payload.zohoInvoiceId, {
          customerId: resolved.customerChanged ? resolved.customerId : undefined,
          lines: [{ ...resolved.line, taxId }],
        });

        const newPayload = {
          ...payload,
          customerId: resolved.customerId,
          customerName,
          customerEmail,
          description: resolved.description,
          amount: updated.sub_total ?? resolved.amount,
          total: updated.total ?? resolved.amount,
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
        },
        output: { invoiceNumber: newPayload.invoiceNumber, total: newPayload.total },
      }).catch(() => {});

      return saved;
    }),
});
