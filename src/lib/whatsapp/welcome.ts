/**
 * What FinAI says on WhatsApp when a number joins a company: who joined, the
 * plan, the access, and every function the bot offers to that access.
 *
 * Keep the two lists below in step with the bot. When it gains or loses a
 * function (src/lib/ai/tools/whatsapp.ts, src/lib/whatsapp/handle-message.ts),
 * edit them here. WhatsApp shows *single asterisks* as bold.
 */

/** Functions every linked number has, including those linked for expenses only. */
export const EXPENSES_FUNCTIONS = [
  "🧾 *Expenses*: send a photo or PDF of a bill, or tell me the amount, vendor, GST and date",
  "🔎 *Invoices*: ask which invoices are unpaid, or what was billed recently",
  "👥 *Contacts*: look up a client or vendor",
];

/** Functions for numbers linked with full access. */
export const FULL_ACCESS_FUNCTIONS = [
  "🧾 *Expenses*: send a photo or PDF of a bill, or tell me the amount, vendor, GST and date",
  "📄 *Invoices*: tell me the client, the amount and what it's for. I'll draft it in Zoho Books and send it to you to approve",
  "👥 *Clients*: add a new client to Zoho Books, or look up a client or vendor",
  "🔎 *Unpaid invoices*: ask which invoices are unpaid, or what was billed recently",
  '👛 *Wallets and journals*: wallet top-ups, advances, loans, transfers and corrections, e.g. "Added ₹5,000 to my Uber wallet and used ₹200"',
  "🏦 *Bank statements*: send the PDF and I'll import it and sort each line into a category",
  '📊 *Profit and loss*: ask for any period, e.g. "P&L for November", and I\'ll send a chart',
  "📥 *Vendor bills*: when a vendor's invoice reaches FinAI by email, I'll ask you here before adding it to Zoho Books",
];

const PLAN_LABEL: Record<string, string> = { basic: "Basic", pro: "Pro", exclusive: "Exclusive" };

export interface WelcomeDetails {
  orgName: string;
  /** The person who joined, when FinAI knows them. */
  name?: string | null;
  plan?: string | null;
  canInvoice: boolean;
  /** The number was already linked to this company, and its access changed. */
  relinked?: boolean;
  /** Voice notes can be understood (a speech-to-text key is set). */
  voiceNotes?: boolean;
}

/** The message a number gets once its joining code works. */
export function welcomeText(w: WelcomeDetails): string {
  const firstName = (w.name ?? "").trim().split(/\s+/)[0];
  const lead = w.relinked
    ? `✅ Your access to *${w.orgName}* on FinAI is updated.`
    : `✅ Welcome to FinAI${firstName ? `, ${firstName}` : ""}! You've joined *${w.orgName}*.`;
  const plan = PLAN_LABEL[w.plan ?? ""];
  const account = [
    plan && `Your plan: ${plan}`,
    `Your access: ${w.canInvoice ? "Full" : "Expenses only"}`,
  ]
    .filter(Boolean)
    .join("\n");
  const functions = w.canInvoice ? FULL_ACCESS_FUNCTIONS : EXPENSES_FUNCTIONS;
  return [
    lead,
    account,
    "We're ready to onboard you. Here's everything you can do with me:",
    functions.join("\n"),
    `${w.voiceNotes ? "🎙️ You can also send voice notes. " : ""}Send your first request whenever you're ready.`,
  ].join("\n\n");
}
