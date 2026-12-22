import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { memberships, whatsappLinks } from "@/lib/db/schema";
import {
  describeLimit,
  getApprovalLimit,
  LIMIT_CHOICES,
  limitLabel,
  parseLimit,
  rupees,
  setApprovalLimit,
} from "@/lib/settings/approval-limit";
import {
  DEFAULT_SUMMARY_TIME,
  formatSummaryTime,
  isSummaryTime,
  parseSummaryTime,
  TIME_CHOICES,
} from "@/lib/settings/summary-time";
import { logActivity } from "@/lib/trpc/routers/activity";
import { sendApprovalButtons, sendListMessage, sendTextMessage } from "./client";
import { toE164 } from "./join-code";

/**
 * SETTINGS in WhatsApp: shows the company's approval limit and this number's
 * daily summary time, and changes them by a tap or a typed line ("LIMIT 15000",
 * "SUMMARY 7 pm", "SUMMARY OFF"). The approval limit is the whole company's;
 * the summary time belongs to the number.
 */

export type SettingsCommand =
  | { kind: "show" }
  | { kind: "limit_menu" }
  | { kind: "limit_other" }
  | { kind: "limit"; limit: number }
  | { kind: "limit_invalid" }
  | { kind: "time_menu" }
  | { kind: "time_other" }
  | { kind: "time"; time: string }
  | { kind: "time_invalid" }
  | { kind: "summary_off" }
  | { kind: "summary_on" }
  /** "SUMMARY": send the daily summary now. */
  | { kind: "summary_now" };

/** Button and list ids start with this. */
export const SETTINGS_ID_PREFIX = "set:";

const ids = {
  limitMenu: "set:limit_menu",
  timeMenu: "set:time_menu",
  summaryOff: "set:summary_off",
  summaryOn: "set:summary_on",
  limit: (v: number | "other") => `set:limit:${v}`,
  time: (v: string) => `set:time:${v}`,
};

/** Read a typed settings line. Null for anything else, which goes to the AI as usual. */
export function parseSettingsText(text: string): SettingsCommand | null {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/, "")
    .replace(/\s+/g, " ");
  if (/^\/?(my |show |open )?settings?$/.test(t)) return { kind: "show" };
  if (/^(turn off|stop|pause) (the |my )?(daily )?summary$/.test(t)) return { kind: "summary_off" };
  if (/^(turn on|start|resume) (the |my )?(daily )?summary$/.test(t)) return { kind: "summary_on" };

  const limit = t.match(/^(?:approval )?limit(?: (?:to|is|=|:))?(?: (.+))?$/);
  if (limit) {
    if (!limit[1]) return { kind: "limit_menu" };
    const value = parseLimit(limit[1]);
    if (value !== null) return { kind: "limit", limit: value };
    // "limit 15,0000" is a mistyped amount; "limit on my card?" is a question for the AI.
    return /\d/.test(limit[1]) ? { kind: "limit_invalid" } : null;
  }

  const summary = t.match(/^(?:daily )?summary(?: (.+))?$/);
  if (summary) {
    if (summary[1] === undefined) return { kind: "summary_now" };
    const rest = summary[1].replace(/^(?:time|at|to)(?: (?:at|to))?\b ?/, "");
    const aboutTime = rest !== summary[1];
    if (!rest) return { kind: "time_menu" };
    if (/^(off|stop|no|none)$/.test(rest)) return { kind: "summary_off" };
    if (/^(on|start|yes)$/.test(rest)) return { kind: "summary_on" };
    const time = parseSummaryTime(rest);
    if (time) return { kind: "time", time };
    // "summary at 25" is a mistyped time; "summary of last month" is a question for the AI.
    return aboutTime ? { kind: "time_invalid" } : null;
  }
  return null;
}

/** Read a tapped settings button or list row ("set:…"). */
export function parseSettingsId(id: string): SettingsCommand | null {
  if (!id.startsWith(SETTINGS_ID_PREFIX)) return null;
  if (id === ids.limitMenu) return { kind: "limit_menu" };
  if (id === ids.timeMenu) return { kind: "time_menu" };
  if (id === ids.summaryOff) return { kind: "summary_off" };
  if (id === ids.summaryOn) return { kind: "summary_on" };
  if (id === ids.limit("other")) return { kind: "limit_other" };
  if (id === ids.time("other")) return { kind: "time_other" };
  if (id.startsWith("set:limit:")) {
    const value = Number(id.slice("set:limit:".length));
    return Number.isInteger(value) && value >= 0 ? { kind: "limit", limit: value } : null;
  }
  if (id.startsWith("set:time:")) {
    const time = id.slice("set:time:".length);
    return isSummaryTime(time) ? { kind: "time", time } : null;
  }
  return null;
}

export interface SettingsSender {
  orgId: string;
  userId: string | null;
  canInvoice: boolean;
}

/**
 * May this number change the company's approval limit? It needs full access,
 * and the member it belongs to (if any) can't be a viewer.
 */
async function mayChangeLimit(sender: SettingsSender): Promise<boolean> {
  if (!sender.canInvoice) return false;
  if (!sender.userId) return true;
  const [m] = await db
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.orgId, sender.orgId), eq(memberships.userId, sender.userId)))
    .limit(1);
  return Boolean(m && m.role !== "viewer");
}

interface NumberSettings {
  summaryTime: string;
  summaryOff: boolean;
}

async function numberSettings(phone: string): Promise<NumberSettings> {
  const [row] = await db
    .select({ summaryTime: whatsappLinks.summaryTime, summaryOff: whatsappLinks.summaryOff })
    .from(whatsappLinks)
    .where(eq(whatsappLinks.phone, phone))
    .limit(1);
  return {
    summaryTime: row?.summaryTime ?? DEFAULT_SUMMARY_TIME,
    summaryOff: row?.summaryOff ?? false,
  };
}

/** The settings message, as text. Exported for tests. */
export function settingsText(args: {
  limit: number;
  canInvoice: boolean;
  mayChangeLimit: boolean;
  summary: NumberSettings;
}): string {
  const lines = [
    "*Your FinAI settings*",
    "",
    "*Approval limit* · whole company",
    describeLimit(args.limit),
    "Client invoices always wait for your yes.",
    "",
    "*Daily summary* · this number",
  ];
  if (!args.canInvoice) {
    lines.push("Daily summaries go to numbers with full access.");
  } else if (args.summary.summaryOff) {
    lines.push("Off.");
  } else {
    lines.push(`Every day at ${formatSummaryTime(args.summary.summaryTime)}.`);
  }
  if (args.canInvoice) {
    const examples = [
      ...(args.mayChangeLimit ? ["LIMIT 15000", "LIMIT ALL"] : []),
      "SUMMARY 7 pm",
      args.summary.summaryOff ? "SUMMARY ON" : "SUMMARY OFF",
    ];
    lines.push("", `Tap below to change one, or type it, like ${examples.join(" · ")}`);
  }
  return lines.join("\n");
}

const NOT_ALLOWED_LIMIT =
  "Only an owner or accountant with full access can change the company's approval limit.";
const NO_SUMMARY =
  "Daily summaries go to numbers with full access, so there's nothing to change here.";

/** Change one setting. Returns the reply. Shared by the SETTINGS command and the AI tool. */
export async function applySetting(
  sender: SettingsSender & { phone: string },
  change:
    | { kind: "limit"; limit: number }
    | { kind: "time"; time: string }
    | { kind: "summary_off" }
    | { kind: "summary_on" },
): Promise<string> {
  const actor = sender.userId ? `user:${sender.userId}` : "whatsapp";
  if (change.kind === "limit") {
    if (!(await mayChangeLimit(sender))) return NOT_ALLOWED_LIMIT;
    const before = await getApprovalLimit(sender.orgId);
    await setApprovalLimit(sender.orgId, change.limit);
    logActivity({
      orgId: sender.orgId,
      actor,
      action: "settings:approval_limit",
      entityType: "organization",
      entityRef: sender.orgId,
      input: { from: before, to: change.limit },
    }).catch(() => {});
    return change.limit <= 0
      ? "Done. Every bill now waits for a yes before it's added. This is for the whole company."
      : `Done. Bills under ${rupees(change.limit)} are now added without asking, and ${rupees(change.limit)} or more waits for a yes. This is for the whole company.`;
  }

  if (!sender.canInvoice) return NO_SUMMARY;
  const phone = sender.phone;
  if (change.kind === "summary_off") {
    await db.update(whatsappLinks).set({ summaryOff: true }).where(eq(whatsappLinks.phone, phone));
    return "Done. I won't send the daily summary. Reply SUMMARY ON to start it again.";
  }
  const time = change.kind === "time" ? change.time : (await numberSettings(phone)).summaryTime;
  await db
    .update(whatsappLinks)
    .set({ summaryOff: false, ...(change.kind === "time" ? { summaryTime: time } : {}) })
    .where(eq(whatsappLinks.phone, phone));
  return `Done. Your daily summary will come at ${formatSummaryTime(time)} every day.`;
}

/** Act on a settings command from a linked number, replying in the chat. */
export async function handleSettings(
  sender: SettingsSender,
  from: string,
  cmd: Exclude<SettingsCommand, { kind: "summary_now" }>,
): Promise<void> {
  const phone = toE164(from);
  if (!phone) return;
  const reply = (text: string) => sendTextMessage({ to: from, text });

  switch (cmd.kind) {
    case "show": {
      const [limit, summary, canChange] = await Promise.all([
        getApprovalLimit(sender.orgId),
        numberSettings(phone),
        mayChangeLimit(sender),
      ]);
      const body = settingsText({
        limit,
        canInvoice: sender.canInvoice,
        mayChangeLimit: canChange,
        summary,
      });
      if (!sender.canInvoice) {
        await reply(body);
        return;
      }
      await sendApprovalButtons({
        to: from,
        body,
        buttons: [
          ...(canChange ? [{ id: ids.limitMenu, title: "Change limit" }] : []),
          { id: ids.timeMenu, title: "Change time" },
          summary.summaryOff
            ? { id: ids.summaryOn, title: "Turn on summary" }
            : { id: ids.summaryOff, title: "Turn off summary" },
        ],
      });
      return;
    }
    case "limit_menu": {
      if (!(await mayChangeLimit(sender))) {
        await reply(NOT_ALLOWED_LIMIT);
        return;
      }
      const current = await getApprovalLimit(sender.orgId);
      const mark = (v: number) => (v === current ? "Current limit" : undefined);
      await sendListMessage({
        to: from,
        body: `Bills under the limit are added to your books without asking. It's ${limitLabel(current)} now. Pick a new limit for the whole company.`,
        button: "Pick a limit",
        sections: [
          {
            rows: [
              ...LIMIT_CHOICES.map((v) => ({
                id: ids.limit(v),
                title: rupees(v),
                description: mark(v),
              })),
              {
                id: ids.limit(0),
                title: "Approve every bill",
                description: mark(0) ?? "Every bill waits for a yes",
              },
              {
                id: ids.limit("other"),
                title: "Another amount",
                description: "Type it, like LIMIT 25000",
              },
            ],
          },
        ],
      });
      return;
    }
    case "time_menu": {
      if (!sender.canInvoice) {
        await reply(NO_SUMMARY);
        return;
      }
      const current = (await numberSettings(phone)).summaryTime;
      const row = (t: string) => ({
        id: ids.time(t),
        title: formatSummaryTime(t),
        description: t === current ? "Current time" : undefined,
      });
      await sendListMessage({
        to: from,
        body: "When should I send your daily summary?",
        button: "Pick a time",
        sections: [
          { title: "Morning", rows: TIME_CHOICES.filter((t) => t < "12:00").map(row) },
          {
            title: "Afternoon and evening",
            rows: TIME_CHOICES.filter((t) => t >= "12:00").map(row),
          },
          {
            title: "Other",
            rows: [
              {
                id: ids.time("other"),
                title: "Another time",
                description: "Type it, like SUMMARY 7:30 pm",
              },
            ],
          },
        ],
      });
      return;
    }
    case "limit_other":
      await reply("Type the amount, like LIMIT 25000. LIMIT ALL makes every bill wait for a yes.");
      return;
    case "time_other":
      await reply("Type the time, like SUMMARY 7:30 pm. I'll round it to the nearest half hour.");
      return;
    case "limit_invalid":
      await reply(
        "I couldn't read that amount. Type it like LIMIT 15000, or LIMIT ALL to approve every bill.",
      );
      return;
    case "time_invalid":
      await reply("I couldn't read that time. Type it like SUMMARY 7 pm or SUMMARY 9:30 am.");
      return;
    default:
      await reply(await applySetting({ ...sender, phone }, cmd));
  }
}
