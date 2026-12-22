import { tool } from "ai";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { whatsappLinks } from "@/lib/db/schema";
import { getApprovalLimit } from "@/lib/settings/approval-limit";
import { DEFAULT_SUMMARY_TIME, isSummaryTime } from "@/lib/settings/summary-time";
import { toE164 } from "@/lib/whatsapp/join-code";
import { applySetting, settingsText } from "@/lib/whatsapp/settings";

/**
 * Read or change FinAI's settings from a WhatsApp chat in the person's own
 * words ("make the approval limit 20k", "send my summary at 8 in the evening").
 * Typing SETTINGS does the same without the AI (src/lib/whatsapp/settings.ts).
 */
export function buildUpdateSettings(ctx: {
  orgId: string;
  userId?: string | null;
  whatsappTo?: string;
}) {
  return tool({
    description:
      "Show or change FinAI's settings. The approval limit is for the whole company: bills and expenses under it are added without asking, and it or more waits for a yes; 0 means every bill waits. Client invoices always wait for a yes, whatever the limit. The daily summary time is for this WhatsApp number. Call with no fields to read the current settings. Only change what the user clearly asked to change, and tell them the reply this tool returns.",
    inputSchema: z.object({
      approvalLimit: z
        .number()
        .int()
        .min(0)
        .max(10_000_000)
        .optional()
        .describe("New limit in whole rupees, e.g. 15000. 0 = every bill needs a yes."),
      summaryTime: z
        .string()
        .optional()
        .describe(
          'When to send the daily summary, "HH:MM" 24-hour India time on the hour or half hour, e.g. "19:00".',
        ),
      summaryOn: z
        .boolean()
        .optional()
        .describe("false turns the daily summary off, true back on."),
    }),
    execute: async (input) => {
      const phone = ctx.whatsappTo ? toE164(ctx.whatsappTo) : null;
      if (!phone) return "Settings can only be changed from WhatsApp.";
      const sender = { orgId: ctx.orgId, userId: ctx.userId ?? null, canInvoice: true, phone };
      const replies: string[] = [];
      if (input.approvalLimit !== undefined) {
        replies.push(await applySetting(sender, { kind: "limit", limit: input.approvalLimit }));
      }
      if (input.summaryTime !== undefined) {
        if (!isSummaryTime(input.summaryTime)) {
          replies.push('The time must be "HH:MM" on the hour or half hour, like "19:00".');
        } else {
          replies.push(await applySetting(sender, { kind: "time", time: input.summaryTime }));
        }
      }
      if (input.summaryOn !== undefined) {
        replies.push(
          await applySetting(sender, { kind: input.summaryOn ? "summary_on" : "summary_off" }),
        );
      }
      if (replies.length) return replies.join("\n");

      const [link] = await db
        .select({ summaryTime: whatsappLinks.summaryTime, summaryOff: whatsappLinks.summaryOff })
        .from(whatsappLinks)
        .where(eq(whatsappLinks.phone, phone))
        .limit(1);
      return settingsText({
        limit: await getApprovalLimit(ctx.orgId),
        canInvoice: true,
        mayChangeLimit: true,
        summary: {
          summaryTime: link?.summaryTime ?? DEFAULT_SUMMARY_TIME,
          summaryOff: link?.summaryOff ?? false,
        },
      });
    },
  });
}
