/**
 * Plain-English lines for pency.ai's activity log (ai_activity_log), for the
 * customer portal. Only a few known fields are read from an entry's input and
 * output; raw error text and anything else in the log is never shown.
 */

export interface ActivityEntry {
  id: string;
  actor: string;
  action: string;
  entityType: string | null;
  entityRef: string | null;
  input: unknown;
  output: unknown;
  success: boolean;
  createdAt: string | Date;
}

export type ActivityKind = "invoice" | "bill" | "approval" | "team" | "insight" | "setup" | "other";
export type ActivitySource = "WhatsApp" | "Web" | "Automatic" | "You" | "pency.ai";

export interface ActivityLine {
  id: string;
  title: string;
  detail?: string;
  kind: ActivityKind;
  source: ActivitySource;
  ok: boolean;
  at: string;
  /** Set when this line is a finished piece of work worth counting. */
  counts?: "invoice" | "bill";
}

const INR = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, 120) : undefined;
}
function money(v: unknown): string | undefined {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? INR.format(n) : undefined;
}
const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" · ") || undefined;

export function activitySource(actor: string): ActivitySource {
  if (actor === "ai_whatsapp") return "WhatsApp";
  if (actor === "ai_web") return "Web";
  if (actor === "cron") return "Automatic";
  if (actor.startsWith("user:")) return "You";
  return "pency.ai";
}

export function describeActivity(e: ActivityEntry): ActivityLine {
  const input = obj(e.input);
  const output = obj(e.output);
  const at = typeof e.createdAt === "string" ? e.createdAt : e.createdAt.toISOString();
  const base = { id: e.id, source: activitySource(e.actor), ok: e.success, at };
  const line = (
    kind: ActivityKind,
    title: string,
    detail?: string,
    counts?: ActivityLine["counts"],
  ): ActivityLine => ({ ...base, kind, title, detail, ...(counts && e.success ? { counts } : {}) });
  const invoiceNo = str(output.invoiceNumber);

  switch (e.action) {
    case "tool:draftZohoInvoice":
      return line(
        "invoice",
        `Drafted invoice${invoiceNo ? ` ${invoiceNo}` : ""} for your approval`,
        join(str(input.customerName), money(input.amount)),
        "invoice",
      );
    case "tool:draftZohoInvoice:deliveryFailed":
      return line(
        "invoice",
        "Couldn’t send the invoice preview on WhatsApp",
        "It’s waiting in Approvals",
      );
    case "tool:createInvoice":
      return line(
        "invoice",
        `Created invoice${e.entityRef ? ` ${e.entityRef}` : ""}`,
        money(output.total),
        "invoice",
      );
    case "tool:createZohoClient":
      return line("invoice", "Added a new client", str(input.name) ?? str(input.customerName));
    case "tool:recordExpense":
      return line(
        "bill",
        "Recorded a bill",
        join(str(input.vendorName), money(input.amount)),
        "bill",
      );
    case "tool:recordExpense:zoho":
      return line(
        "bill",
        "Added an expense to Zoho Books",
        join(str(input.vendorName), money(output.total)),
        "bill",
      );
    case "tool:recordExpense:queued":
      return line(
        "bill",
        "A bill is waiting for your approval",
        join(str(input.vendorName), money(input.amount)),
      );
    case "tool:learnVendorCategory":
      return line("bill", "Learned how you categorise a vendor", str(input.vendorName));
    case "tool:getBankPnL":
      return line("insight", "Prepared a profit and loss from your bank transactions");
    case "approval:approved":
      return line("approval", "Approved and sent an invoice", invoiceNo);
    case "approval:edited":
      return line("approval", "Approved an invoice after editing it", invoiceNo);
    case "approval:rejected":
      return line("approval", "Rejected an invoice");
    case "approval:invoice_edited":
      return line(
        "approval",
        "Edited an invoice before approving",
        join(invoiceNo, money(output.total)),
      );
    case "approval:post_failed":
      return line("approval", "An approved invoice couldn’t be sent", "Try again from Approvals");
    case "approval:void_failed":
      return line("approval", "A rejected invoice couldn’t be voided in Zoho Books");
    case "member:invite":
      return line("team", "Invited someone to your team", str(input.email));
    case "member:add":
      return line("team", "Added a team member", str(input.email));
    case "member:remove":
      return line("team", "Removed a team member");
    case "member:setRole":
      return line("team", "Changed a team member’s role", str(input.role));
    case "invite:accepted":
      return line("team", "A team member joined");
    case "briefing:morning":
      return line("insight", "Sent your morning briefing", str(output.headline));
    case "anomaly:detected": {
      const n = Number(output.anomaliesFound ?? 0);
      return line(
        "insight",
        `Spotted ${n || "some"} unusual entr${n === 1 ? "y" : "ies"} to check`,
      );
    }
    case "anomaly:scan":
      return line("insight", "Checked your books for unusual entries");
    case "cron:nudges":
      return line("insight", "Sent payment reminders");
    case "bank:connect":
      return line("setup", "Connected a bank account");
    case "gstr2b:upload":
      return line("setup", "Uploaded a GSTR-2B for the GST credit check");
  }
  // Unknown or older entries: make the action readable.
  const words = e.action
    .replace(/^tool:/, "")
    .replace(/[:_]/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .trim()
    .toLowerCase();
  return line("other", words ? words[0].toUpperCase() + words.slice(1) : "Activity");
}
