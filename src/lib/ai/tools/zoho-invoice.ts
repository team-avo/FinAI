import { tool } from "ai";
import { and, eq, gt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import {
  describeDuplicates,
  findDuplicateInvoices,
  type InvoiceRequest,
} from "@/lib/approvals/duplicates";
import { enqueueApproval } from "@/lib/approvals/enqueue";
import { db } from "@/lib/db/client";
import { approvalQueue, users } from "@/lib/db/schema";
import { pickInvoiceGstRate } from "@/lib/gst-rates";
import { getOrgGstRates } from "@/lib/org-gst-rates";
import { logActivity } from "@/lib/trpc/routers/activity";
import { formatINR } from "@/lib/utils";
import { sendApprovalButtons, sendDocument, uploadMedia } from "@/lib/whatsapp/client";
import { findConnectionForUserOrg } from "@/lib/zoho/auth";
import { chooseGstTax } from "@/lib/zoho/gst";
import {
  createZohoDraftInvoice,
  getZohoContact,
  getZohoInvoicePdf,
  getZohoOrganisationState,
  listZohoTaxes,
  resolveZohoCustomer,
} from "@/lib/zoho/invoices";

/**
 * The "create an invoice by chat" tool for the WhatsApp flow.
 *
 * It deliberately only drafts — it never emails the client. The sequence is:
 *   1. resolve the Zoho connection for the org (any teammate's will do),
 *   2. resolve the named customer in Zoho Books (bail out, don't guess, if it's
 *      ambiguous or missing),
 *   3. create a DRAFT invoice in Zoho,
 *   4. queue an `invoice_send` approval (the source of truth — approvable from
 *      the web Approvals tab as well as WhatsApp),
 *   5. push the PDF + Approve/Reject buttons to the sender for sign-off.
 *
 * The actual email-and-mark-sent happens later in the approval resolver, gated
 * on the user tapping Approve. The resolver reads the Zoho invoice id and the
 * recipient off the approval payload; the button id carries the approval id so
 * a tap maps straight back to the right pending invoice.
 */

export const draftZohoInvoiceParams = z.object({
  customerName: z
    .string()
    .describe("The client to bill, exactly as the user named them. Matched against Zoho Books."),
  customerId: z
    .string()
    .optional()
    .describe(
      "Zoho client id, when createZohoClient just created the client or reported it exists.",
    ),
  amount: z
    .number()
    .positive()
    .describe("Line amount in INR, before GST unless gstMode is 'included'."),
  description: z
    .string()
    .describe("What the invoice is for, e.g. 'October retainer'. Becomes the line item."),
  gstRate: z
    .number()
    .optional()
    .describe(
      "GST rate in percent. Leave it out to use the company's usual rate (Settings → Tax Rates). Only set it if the user names a rate.",
    ),
  gstRateConfirmed: z
    .boolean()
    .optional()
    .describe(
      "True only after the user confirmed a GST rate the company doesn't usually charge, when the tool asked.",
    ),
  gstMode: z
    .enum(["extra", "included", "none"])
    .optional()
    .describe(
      "'extra' (default): GST is added on top. 'included': the amount already includes GST. 'none': no GST. Overseas clients never get GST.",
    ),
  date: z.string().optional().describe("Invoice date YYYY-MM-DD. Defaults to today."),
  referenceNumber: z.string().optional().describe("Optional PO / reference number."),
  notes: z.string().optional().describe("Optional note shown on the invoice."),
  confirmedNotDuplicate: z
    .boolean()
    .optional()
    .describe(
      "True only after the user confirmed this is a separate invoice from the possible duplicates the tool reported.",
    ),
});

type DraftZohoInvoiceInput = z.infer<typeof draftZohoInvoiceParams>;

export interface ZohoInvoiceToolContext {
  orgId: string;
  /** The sender's WhatsApp number to send the draft + buttons to. */
  whatsappTo?: string;
  /** Resolved app user, if any (WhatsApp senders usually have none). */
  userId?: string;
}

/**
 * Build the draftZohoInvoice tool bound to an org (and, on WhatsApp, the
 * sender's number so the PDF + approval buttons can be delivered back).
 */
export function buildDraftZohoInvoice(ctx: ZohoInvoiceToolContext) {
  return tool({
    description:
      "Create a DRAFT invoice in Zoho Books for a customer and send it to the user on WhatsApp for approval. " +
      "Does NOT email the client — the invoice is only emailed after the user approves it. " +
      "Use when the user asks to invoice/bill a client for an amount.",
    inputSchema: draftZohoInvoiceParams,
    execute: async (input: DraftZohoInvoiceInput) => {
      const conn = await findConnectionForUserOrg(ctx.userId, ctx.orgId);
      if (!conn) {
        return "No Zoho Books connection for this business yet. Connect Zoho in the app (Settings → Integrations) first, then try again.";
      }

      // Resolve the customer — never guess who to bill. A client id from
      // createZohoClient is exact; a name is matched against Zoho.
      const { customer, matches } = input.customerId
        ? { customer: await getZohoContact(conn, input.customerId), matches: [] }
        : await resolveZohoCustomer(conn, input.customerName);
      if (!customer) {
        if (matches.length === 0) {
          return `No client named "${input.customerName}" in Zoho Books. Check the spelling, or offer to create them as a new client with createZohoClient.`;
        }
        const names = matches
          .slice(0, 5)
          .map((c) => c.contact_name)
          .join(", ");
        return `Found several customers matching "${input.customerName}": ${names}. Which one should I bill? Reply with the exact name.`;
      }

      // Has anyone already asked for this invoice? Partners share one FinAI.
      if (!input.confirmedNotDuplicate) {
        const previous = await recentInvoiceRequests(ctx.orgId, customer.contact_id);
        const matches = findDuplicateInvoices(
          { customerId: customer.contact_id, description: input.description, amount: input.amount },
          previous,
        );
        if (matches.length) {
          return [
            `Not drafted yet: FinAI's duplicate check found earlier invoice requests for ${customer.contact_name}:`,
            describeDuplicates(matches, { amount: input.amount }),
            "Tell the user what was found and ask whether this is a separate invoice. Only if they confirm, call draftZohoInvoice again with confirmedNotDuplicate set to true.",
          ].join("\n");
        }
      }

      // GST: CGST + SGST inside the business's state, IGST across states, none
      // for overseas clients. Zoho needs the tax on every line.
      const [client, businessState, taxes, companyRates] = await Promise.all([
        getZohoContact(conn, customer.contact_id),
        getZohoOrganisationState(conn),
        listZohoTaxes(conn),
        getOrgGstRates(ctx.orgId),
      ]);
      // The rate: the one the user named, or the company's usual one. A rate
      // the company doesn't charge needs the user's OK. No GST, no question.
      const chargesGst = input.gstMode !== "none" && client.gst_treatment !== "overseas";
      const rate = pickInvoiceGstRate({
        requested: input.gstRate,
        companyRates,
        confirmed: input.gstRateConfirmed,
      });
      if (chargesGst && !rate.ok) return rate.message;
      const gst = chooseGstTax({
        taxes,
        rate: rate.ok ? rate.rate : (input.gstRate ?? 18),
        mode: input.gstMode ?? "extra",
        overseas: client.gst_treatment === "overseas",
        clientState: client.place_of_contact ?? client.billing_address?.state,
        businessState,
      });
      if (!gst.ok) return `Not drafted: ${gst.error}`;

      // 1. Draft it in Zoho (nothing leaves Zoho yet).
      const invoice = await createZohoDraftInvoice(conn, {
        customerId: customer.contact_id,
        lines: [{ name: input.description, rate: input.amount, taxId: gst.taxId }],
        isInclusiveTax: gst.inclusive,
        date: input.date,
        notes: input.notes,
        referenceNumber: input.referenceNumber,
      });

      // 2. Queue the approval. This is the source of truth for the send — it can
      //    be actioned from the web Approvals tab too, not just WhatsApp.
      const approval = await enqueueApproval({
        orgId: ctx.orgId,
        type: "invoice_send",
        sourceChannel: "whatsapp",
        payload: {
          zohoConnectionId: conn.id,
          zohoInvoiceId: invoice.invoice_id,
          invoiceNumber: invoice.invoice_number,
          customerId: customer.contact_id,
          customerName: customer.contact_name,
          customerEmail: customer.email ?? null,
          description: input.description,
          amount: invoice.sub_total ?? input.amount,
          total: invoice.total,
          whatsappTo: ctx.whatsappTo ?? null,
          requestedBy: await requesterName(ctx),
        },
      });

      logActivity({
        orgId: ctx.orgId,
        actor: "ai_whatsapp",
        action: "tool:draftZohoInvoice",
        entityType: "approval",
        entityRef: approval.id,
        input: { customerName: input.customerName, amount: input.amount },
        output: { zohoInvoiceId: invoice.invoice_id, invoiceNumber: invoice.invoice_number },
      }).catch(() => {});

      const totalLabel = formatINR(invoice.total);
      const toLabel = customer.email ? ` at ${customer.email}` : "";

      // 3. Best-effort: push the PDF + Approve/Reject buttons to the sender.
      //    The draft + approval already persist, so a WhatsApp failure here
      //    still leaves the invoice approvable from the web app.
      if (ctx.whatsappTo) {
        try {
          const pdf = await getZohoInvoicePdf(conn, invoice.invoice_id);
          const filename = `Invoice-${invoice.invoice_number}.pdf`;
          const mediaId = await uploadMedia(pdf, { filename });

          await sendDocument({
            to: ctx.whatsappTo,
            mediaId,
            filename,
            caption: `Draft ${invoice.invoice_number} for ${customer.contact_name} — ${totalLabel}`,
          });

          await sendApprovalButtons({
            to: ctx.whatsappTo,
            body: `Email ${invoice.invoice_number} to ${customer.contact_name}${toLabel}? Tap Approve to send it, or Reject to cancel it.`,
            buttons: [
              { id: `inv_approve:${approval.id}`, title: "Approve & send" },
              { id: `inv_reject:${approval.id}`, title: "Reject" },
            ],
          });

          return `Drafted ${invoice.invoice_number} for ${customer.contact_name} (${totalLabel}, ${gst.label}) and sent it to you for approval. It won't be emailed until you tap Approve.`;
        } catch (err) {
          logActivity({
            orgId: ctx.orgId,
            actor: "ai_whatsapp",
            action: "tool:draftZohoInvoice:deliveryFailed",
            entityType: "approval",
            entityRef: approval.id,
            output: { error: String(err) },
          }).catch(() => {});

          return `Drafted ${invoice.invoice_number} for ${customer.contact_name} (${totalLabel}, ${gst.label}), but I couldn't send the PDF preview on WhatsApp just now. You can review and approve it in the app's Approvals tab — it won't be emailed until then.`;
        }
      }

      return `Drafted ${invoice.invoice_number} for ${customer.contact_name} (${totalLabel}, ${gst.label}). Review and approve it in the app's Approvals tab — it won't be emailed until then.`;
    },
  });
}

/** Invoice requests for this client over the last year, except rejected ones. */
async function recentInvoiceRequests(orgId: string, customerId: string): Promise<InvoiceRequest[]> {
  const yearAgo = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
  const rows = await db
    .select()
    .from(approvalQueue)
    .where(
      and(
        eq(approvalQueue.orgId, orgId),
        eq(approvalQueue.type, "invoice_send"),
        ne(approvalQueue.status, "rejected"),
        gt(approvalQueue.createdAt, yearAgo),
        sql`${approvalQueue.payload}->>'customerId' = ${customerId}`,
      ),
    );
  return rows.map((r) => {
    const p = r.payload as Record<string, unknown>;
    return {
      invoiceNumber: String(p.invoiceNumber ?? ""),
      customerId,
      description: String(p.description ?? ""),
      amount: Number(p.amount ?? p.total ?? 0),
      status: r.status,
      requestedBy: (p.requestedBy as string | undefined) ?? null,
      createdAt: r.createdAt,
    };
  });
}

/** The asking user's name on the web; their number on WhatsApp. */
async function requesterName(ctx: ZohoInvoiceToolContext): Promise<string | null> {
  if (ctx.userId) {
    const [u] = await db.select({ name: users.name }).from(users).where(eq(users.id, ctx.userId));
    if (u?.name) return u.name;
  }
  return ctx.whatsappTo ?? null;
}
