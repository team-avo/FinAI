import { tool } from "ai";
import { z } from "zod";
import { logActivity } from "@/lib/trpc/routers/activity";
import { findConnectionForUserOrg } from "@/lib/zoho/auth";
import { checkClientDetails, sameClientName, similarClientName } from "@/lib/zoho/client-details";
import { createZohoCustomer, listZohoCustomers } from "@/lib/zoho/invoices";

/**
 * The "create a client by chat" tool. It never guesses: the assistant passes
 * only what the user actually wrote, and gets back either the created client or
 * the exact list of missing / wrong details to ask the user about in one reply.
 */
export const createZohoClientParams = z.object({
  name: z.string().describe("The client's legal or business name, exactly as the user wrote it."),
  email: z.string().optional().describe("Billing email. Invoices are emailed here."),
  phone: z.string().optional().describe("Phone number as the user wrote it."),
  address: z.string().optional().describe("Street and area of the billing address."),
  city: z.string().optional(),
  state: z.string().optional().describe("Indian state, or the region for overseas clients."),
  postalCode: z.string().optional().describe("PIN code for India, postal or ZIP code elsewhere."),
  country: z.string().optional().describe("Leave out for Indian clients."),
  gstin: z.string().optional().describe("15-character GST number, Indian clients only."),
  pan: z.string().optional().describe("10-character PAN, optional."),
  noGstNumber: z
    .boolean()
    .optional()
    .describe("True only if the user said the Indian client has no GST number."),
  createEvenIfSimilar: z
    .boolean()
    .optional()
    .describe(
      "True only after the user confirmed this is a different client from a similar existing one.",
    ),
});

type CreateZohoClientInput = z.infer<typeof createZohoClientParams>;

export interface ZohoClientToolContext {
  orgId: string;
  userId?: string;
  /** Activity log actor, e.g. "ai_web" or "ai_whatsapp". */
  actor: string;
}

export function buildCreateZohoClient(ctx: ZohoClientToolContext) {
  return tool({
    description:
      "Create a new client (customer) in Zoho Books. Call it as soon as the user asks to add a client, " +
      "with whatever details they gave; it replies with anything missing to ask for. Call it again with " +
      "all details once the user answers. Never invent a detail the user didn't give.",
    inputSchema: createZohoClientParams,
    execute: async (input: CreateZohoClientInput) => {
      const conn = await findConnectionForUserOrg(ctx.userId, ctx.orgId);
      if (!conn) {
        return "No Zoho Books connection for this business yet. Connect Zoho in Settings → Integrations first.";
      }

      const checked = checkClientDetails(input);
      if (!checked.ok) {
        const lines = [
          `Not created yet. Ask the user for all of these in one message:`,
          ...checked.missing.map((m) => `- missing: ${m}`),
          ...checked.invalid.map((m) => `- needs fixing: ${m}`),
        ];
        return lines.join("\n");
      }

      // Never create the same client twice: an exact name or GSTIN match is
      // reused, and a similar name needs the user to confirm. Compared against
      // every client, because Zoho's name search misses "X Pvt Ltd" vs "X".
      const all = await listZohoCustomers(conn);
      const gstin = checked.payload.gst_no;
      const exact = all.find(
        (c) => sameClientName(c.contact_name, input.name) || (gstin && c.gst_no === gstin),
      );
      if (exact) {
        return `Not created: "${exact.contact_name}" already exists in Zoho (client id ${exact.contact_id}). Use that client.`;
      }
      const similar = all.filter((c) => similarClientName(c.contact_name, input.name));
      if (similar.length && !input.createEvenIfSimilar) {
        const names = similar
          .slice(0, 5)
          .map((c) => `"${c.contact_name}"`)
          .join(", ");
        return `Not created yet: Zoho already has similar clients: ${names}. Ask the user whether this is one of them, or a new client.`;
      }

      const created = await createZohoCustomer(conn, checked.payload);

      logActivity({
        orgId: ctx.orgId,
        actor: ctx.actor,
        action: "tool:createZohoClient",
        entityType: "zoho_contact",
        entityRef: created.contact_id,
        input: { name: input.name, gstTreatment: checked.payload.gst_treatment },
        output: { contactId: created.contact_id },
      }).catch(() => {});

      return `Created client in Zoho: ${checked.summary} (client id ${created.contact_id}).`;
    },
  });
}
