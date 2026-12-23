import { and, eq, isNull, ne, or } from "drizzle-orm";
import { addDays, indiaDate } from "@/lib/bank/periods";
import { getBankPnL } from "@/lib/bank/pnl";
import { getBankSyncState, syncBankTransactions } from "@/lib/bank/sync";
import { inSessionWindow } from "@/lib/bills/notify";
import { db } from "@/lib/db/client";
import { whatsappLinks } from "@/lib/db/schema";
import { rupees } from "@/lib/settings/approval-limit";
import { DEFAULT_SUMMARY_TIME, indiaTime } from "@/lib/settings/summary-time";
import { sendApprovalButtons, sendTemplateMessage, sendTextMessage } from "@/lib/whatsapp/client";
import { maskPhone } from "@/lib/whatsapp/join-code";
import { findConnectionForUserOrg } from "@/lib/zoho/auth";
import { zohoFetchAll } from "@/lib/zoho/client";
import type { ZohoInvoice } from "@/lib/zoho/types";
import { bankLinesToCategorise, pendingForNumber, REVIEW_START, type ReviewItem } from "./review";

/**
 * The daily summary on WhatsApp: what needs the person's input first, then the
 * money. Each number with full access gets one a day at the time it picked
 * (SETTINGS), 9:30 am until it picks one.
 *
 * Inside WhatsApp's 24-hour window it's a normal message with a Review now
 * button. Outside it only a Meta-approved template can go: daily_summary_1,
 * _2 or _3 by the number of lines needing input, or daily_summary_clear. The
 * templates are used once WHATSAPP_SUMMARY_TEMPLATE_PREFIX names them (e.g.
 * "daily_summary"); until then a number outside the window is skipped that day.
 */

export const SUMMARY_FOOTER = "Reply SETTINGS to change the time or turn it off";

export interface SummaryInputs {
  invoices: ReviewItem[];
  bills: ReviewItem[];
  bankToCategorise: number;
}

export interface SummaryMoney {
  moneyIn: number;
  moneyOut: number;
  /** Null when FinAI has no bank balances for the company. */
  bankBalance: number | null;
  /** Null when Zoho Books isn't connected or didn't answer. */
  overdue: number | null;
}

export interface DailySummary {
  /** "Mon 21 Dec": the day the money figures cover. */
  dateLabel: string;
  /** At most three lines: invoices, bills, bank transactions. */
  inputs: string[];
  money: SummaryMoney;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
const sum = (items: ReviewItem[]) => items.reduce((s, i) => s + i.total, 0);

/** The "Needs your input" lines, in order. */
export function inputLines(i: SummaryInputs): string[] {
  const lines: string[] = [];
  if (i.invoices.length === 1) {
    const [inv] = i.invoices;
    lines.push(`Approve invoice for ${inv.name ?? "a client"}, ${rupees(inv.total)}`);
  } else if (i.invoices.length > 1) {
    lines.push(`Approve ${i.invoices.length} invoices, ${rupees(sum(i.invoices))}`);
  }
  if (i.bills.length === 1) {
    const [bill] = i.bills;
    lines.push(`Approve bill from ${bill.name ?? "a supplier"}, ${rupees(bill.total)}`);
  } else if (i.bills.length > 1) {
    lines.push(`Approve ${i.bills.length} bills, ${rupees(sum(i.bills))}`);
  }
  if (i.bankToCategorise > 0) {
    const n = i.bankToCategorise;
    lines.push(`Categorise ${n} bank ${plural(n, "transaction", "transactions")}`);
  }
  // A template variable can't hold a new line or a tab.
  return lines.map((l) => l.replace(/[\n\t]+/g, " "));
}

const amountText = (v: number | null) => (v == null ? "not available" : rupees(v));

/** The figures under *Money*, in template order. */
export function moneyValues(m: SummaryMoney): string[] {
  return [rupees(m.moneyIn), rupees(m.moneyOut), amountText(m.bankBalance), amountText(m.overdue)];
}

/** The message body: the same words as the templates, filled in. */
export function summaryBody(s: DailySummary): string {
  const [moneyIn, moneyOut, balance, overdue] = moneyValues(s.money);
  const money = [
    "*Money*",
    `In ${moneyIn} · Out ${moneyOut}`,
    `Bank balance ${balance}`,
    `Overdue from clients ${overdue}`,
  ];
  if (!s.inputs.length) {
    return ["*Nothing needs your input*", "", ...money, "", "Reply with any question."].join("\n");
  }
  return [
    "*Needs your input*",
    ...s.inputs.map((line, n) => `${n + 1}. ${line}`),
    "",
    ...money,
    "",
    "Tap Review now to go through them.",
  ].join("\n");
}

export const summaryHeader = (s: DailySummary) => `Daily summary · ${s.dateLabel}`;

/** The template for a summary, and the values of its variables. */
export function summaryTemplate(
  s: DailySummary,
  prefix: string,
): { name: string; header: string[]; body: string[]; reviewButton: boolean } {
  return {
    name: s.inputs.length ? `${prefix}_${s.inputs.length}` : `${prefix}_clear`,
    header: [s.dateLabel],
    body: [...s.inputs, ...moneyValues(s.money)],
    reviewButton: s.inputs.length > 0,
  };
}

/** Nothing waits for the person and no money moved: no message that day. */
export function nothingToReport(s: DailySummary): boolean {
  return !s.inputs.length && s.money.moneyIn === 0 && s.money.moneyOut === 0;
}

/**
 * The day the money covers: a summary picked for before noon covers
 * yesterday; one at noon or later covers today so far.
 */
export function summaryDay(now: Date, time: string): string {
  const today = indiaDate(now);
  return time < "12:00" ? addDays(today, -1) : today;
}

/** "2026-12-21" → "Mon 21 Dec". */
export function dayLabel(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  const weekday = d.toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
  const day = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return `${weekday} ${day}`;
}

export interface SummaryLink {
  canInvoice: boolean;
  summaryTime: string | null;
  summaryOff: boolean;
  summarySentOn: string | null;
}

/** Is this number's summary for today due and not sent yet? */
export function isDue(link: SummaryLink, now: Date): boolean {
  if (!link.canInvoice || link.summaryOff) return false;
  if (link.summarySentOn === indiaDate(now)) return false;
  return indiaTime(now) >= (link.summaryTime ?? DEFAULT_SUMMARY_TIME);
}

/** Copy the latest week of bank transactions from Zoho if FinAI's copy is over an hour old. */
async function freshenBank(orgId: string, now: Date): Promise<void> {
  const state = await getBankSyncState(orgId);
  if (state && now.getTime() - state.lastSyncedAt.getTime() < 60 * 60 * 1000) return;
  const conn = await findConnectionForUserOrg(null, orgId);
  if (!conn) return;
  const today = indiaDate(now);
  await syncBankTransactions(orgId, conn, { from: addDays(today, -7), to: today }, now);
}

/** Total owed by clients on overdue invoices in Zoho Books. */
async function overdueFromClients(orgId: string): Promise<number | null> {
  const conn = await findConnectionForUserOrg(null, orgId);
  if (!conn) return null;
  const overdue = await zohoFetchAll<ZohoInvoice>(
    conn,
    "/invoices",
    "invoices",
    { query: { status: "overdue" } },
    5,
    200,
  );
  return overdue.reduce((s, inv) => s + Number(inv.balance ?? 0), 0);
}

/** The company's money figures for one day. Shared by every number in the company. */
export async function companyMoney(orgId: string, day: string, now: Date): Promise<SummaryMoney> {
  await freshenBank(orgId, now).catch((err) =>
    console.error(`[daily-summary] bank sync for ${orgId} failed:`, err),
  );
  const [pnl, state, overdue] = await Promise.all([
    getBankPnL(orgId, { from: day, to: day }),
    getBankSyncState(orgId),
    overdueFromClients(orgId).catch((err) => {
      console.error(`[daily-summary] overdue invoices for ${orgId} failed:`, err);
      return null;
    }),
  ]);
  const balances = state?.balances ?? [];
  return {
    moneyIn: pnl.moneyIn,
    moneyOut: pnl.moneyOut,
    bankBalance: balances.length
      ? balances.reduce((s, b) => s + (b.bankBalance ?? b.balance), 0)
      : null,
    overdue,
  };
}

/** Build one number's summary. */
export async function buildSummary(args: {
  orgId: string;
  from: string;
  day: string;
  money: SummaryMoney;
}): Promise<DailySummary> {
  const [pending, bankToCategorise] = await Promise.all([
    pendingForNumber(args.orgId, args.from),
    bankLinesToCategorise(args.orgId),
  ]);
  return {
    dateLabel: dayLabel(args.day),
    inputs: inputLines({
      invoices: pending.filter((i) => i.kind === "invoice"),
      bills: pending.filter((i) => i.kind === "bill"),
      bankToCategorise,
    }),
    money: args.money,
  };
}

export type SummaryOutcome = "buttons" | "text" | "template" | "nothing" | "no_template";

/**
 * Send a summary to one number: a normal message inside the 24-hour window, a
 * template outside it (if the templates are set up).
 */
export async function deliverSummary(
  to: string,
  s: DailySummary,
  opts: { inWindow: boolean },
): Promise<SummaryOutcome> {
  if (!opts.inWindow) {
    const prefix = process.env.WHATSAPP_SUMMARY_TEMPLATE_PREFIX?.trim();
    if (!prefix) return "no_template";
    const t = summaryTemplate(s, prefix);
    await sendTemplateMessage({
      to,
      template: t.name,
      language: process.env.WHATSAPP_SUMMARY_TEMPLATE_LANG?.trim() || "en",
      components: [
        { type: "header", parameters: t.header.map((text) => ({ type: "text", text })) },
        { type: "body", parameters: t.body.map((text) => ({ type: "text", text })) },
        ...(t.reviewButton
          ? [
              {
                type: "button",
                sub_type: "quick_reply",
                index: "0",
                parameters: [{ type: "payload", payload: REVIEW_START }],
              },
            ]
          : []),
      ],
    });
    return "template";
  }
  if (!s.inputs.length) {
    await sendTextMessage({
      to,
      text: `*${summaryHeader(s)}*\n\n${summaryBody(s)}\n\n_${SUMMARY_FOOTER}_`,
    });
    return "text";
  }
  await sendApprovalButtons({
    to,
    header: summaryHeader(s),
    body: summaryBody(s),
    footer: SUMMARY_FOOTER,
    buttons: [{ id: REVIEW_START, title: "Review now" }],
  });
  return "buttons";
}

/** SUMMARY typed in the chat: today's summary now, whatever the time. */
export async function sendSummaryNow(orgId: string, from: string, now = new Date()) {
  const day = summaryDay(now, indiaTime(now));
  const money = await companyMoney(orgId, day, now);
  const s = await buildSummary({ orgId, from, day, money });
  await deliverSummary(from, s, { inWindow: true });
}

/**
 * Send every summary that's due. Safe to call as often as a scheduler likes:
 * each number gets at most one a day, and a number whose time has passed gets
 * it on the next call.
 */
export async function runDailySummaries(now = new Date()) {
  const today = indiaDate(now);
  const links = await db
    .select({
      id: whatsappLinks.id,
      phone: whatsappLinks.phone,
      orgId: whatsappLinks.orgId,
      canInvoice: whatsappLinks.canInvoice,
      summaryTime: whatsappLinks.summaryTime,
      summaryOff: whatsappLinks.summaryOff,
      summarySentOn: whatsappLinks.summarySentOn,
    })
    .from(whatsappLinks)
    .where(and(eq(whatsappLinks.canInvoice, true), eq(whatsappLinks.summaryOff, false)));

  const moneyByOrgDay = new Map<string, Promise<SummaryMoney>>();
  const results: { phone: string; orgId: string; outcome: SummaryOutcome | "error" }[] = [];

  for (const link of links.filter((l) => isDue(l, now))) {
    // Claim today's summary first, so two runs at once can't both send it.
    const [claimed] = await db
      .update(whatsappLinks)
      .set({ summarySentOn: today })
      .where(
        and(
          eq(whatsappLinks.id, link.id),
          or(isNull(whatsappLinks.summarySentOn), ne(whatsappLinks.summarySentOn, today)),
        ),
      )
      .returning({ id: whatsappLinks.id });
    if (!claimed) continue;

    try {
      const day = summaryDay(now, link.summaryTime ?? DEFAULT_SUMMARY_TIME);
      const key = `${link.orgId}:${day}`;
      if (!moneyByOrgDay.has(key)) moneyByOrgDay.set(key, companyMoney(link.orgId, day, now));
      const money = await (moneyByOrgDay.get(key) as Promise<SummaryMoney>);
      const s = await buildSummary({ orgId: link.orgId, from: link.phone, day, money });
      const outcome = nothingToReport(s)
        ? "nothing"
        : await deliverSummary(link.phone, s, { inWindow: await inSessionWindow(link.phone, now) });
      results.push({ phone: maskPhone(link.phone), orgId: link.orgId, outcome });
    } catch (err) {
      // Let a later run try again.
      await db
        .update(whatsappLinks)
        .set({ summarySentOn: link.summarySentOn })
        .where(eq(whatsappLinks.id, link.id));
      console.error(`[daily-summary] ${maskPhone(link.phone)} failed:`, err);
      results.push({ phone: maskPhone(link.phone), orgId: link.orgId, outcome: "error" });
    }
  }
  return results;
}
