import { buildGetBankPnL } from "./bank-pnl";
import { buildImportBankStatement } from "./bank-statement";
import { buildAgentTools, buildRecordExpense } from "./index";
import { buildJournalTools } from "./journal";
import { buildCreateZohoClient } from "./zoho-client";
import { buildDraftZohoInvoice } from "./zoho-invoice";

/** Per-message WhatsApp context threaded through to channel-aware tools. */
export interface WhatsAppToolContext {
  /** The sender's WhatsApp number — where drafts + approval buttons are sent. */
  whatsappTo?: string;
  /** Resolved app user, if the sender maps to one. */
  userId?: string;
  /** Whether this sender's number is linked with invoicing (whatsapp_links.canInvoice). */
  canInvoice?: boolean;
}

/**
 * WhatsApp uses the same tools as web chat, plus Zoho invoicing, with expense
 * capture tagged as the "whatsapp" channel on the approval queue. The routing
 * policy (amounts ≥ ₹5,000 or low-confidence captures go to human review) lives
 * in buildRecordExpense and applies on both channels. Built per-org like the
 * web tools; the webhook also passes the sender's number so draftZohoInvoice
 * can deliver the PDF + Approve/Reject buttons back.
 *
 * createZohoClient, draftZohoInvoice, getBankPnL, importBankStatement and the
 * journal tools (listAccounts, draftJournalEntry, getAccountBalance) are only
 * exposed to numbers linked with invoicing (ctx.canInvoice), so a teammate
 * linked for expenses only can never create a client, bill an invoice, read
 * the P&L, add bank lines or touch the books. Numbers that aren't linked to an
 * org never reach these tools at all.
 *
 * The web chat's P&L tools (getPnL, getThisMonthPnL, getExpenseBreakdown) read
 * FinAI's own ledger, not the business's books, so WhatsApp leaves them out:
 * the P&L here comes from the bank transactions in Zoho Books.
 */
export function buildAgentToolsWhatsApp(orgId: string, ctx: WhatsAppToolContext = {}) {
  const {
    getPnL: _getPnL,
    getThisMonthPnL: _getThisMonthPnL,
    getExpenseBreakdown: _getExpenseBreakdown,
    ...shared
  } = buildAgentTools(orgId);
  const base = {
    ...shared,
    recordExpense: buildRecordExpense("whatsapp", orgId),
  };

  if (!ctx.canInvoice) return base;

  return {
    ...base,
    getBankPnL: buildGetBankPnL({ orgId, userId: ctx.userId, actor: "ai_whatsapp" }),
    importBankStatement: buildImportBankStatement({
      orgId,
      sender: ctx.whatsappTo,
      userId: ctx.userId,
      actor: "ai_whatsapp",
    }),
    createZohoClient: buildCreateZohoClient({ orgId, userId: ctx.userId, actor: "ai_whatsapp" }),
    draftZohoInvoice: buildDraftZohoInvoice({
      orgId,
      whatsappTo: ctx.whatsappTo,
      userId: ctx.userId,
    }),
    ...buildJournalTools({
      orgId,
      userId: ctx.userId,
      whatsappTo: ctx.whatsappTo,
      actor: "ai_whatsapp",
    }),
  };
}
