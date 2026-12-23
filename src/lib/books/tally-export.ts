import { and, asc, eq, gte, inArray, lt } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  approvalQueue,
  chartOfAccounts,
  contacts,
  expenses,
  invoices,
  journalEntries,
  journalLines,
  payments,
} from "@/lib/db/schema";
import { GST_STATES } from "@/lib/zoho/client-details";
import {
  type AccountType,
  buildLedgersXml,
  buildVouchersXml,
  gstDutyHeadFor,
  type TallyLedger,
  type TallyVoucher,
  tallyGroupFor,
  tallyLedgerName,
  voucherTypeFor,
} from "./tally";

/**
 * A company's FinAI books for a date range, as the two TallyPrime import
 * files. Customer and vendor lines get their own ledgers (FinAI posts them
 * to one Receivables or Payables account), named as on the invoice or bill.
 */

const IST_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" });
const istDate = (d: Date) => IST_DAY.format(d);
const istStart = (ymd: string) => new Date(`${ymd}T00:00:00+05:30`);

function nextDay(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function chunks<T>(xs: T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

const stateOfGstin = (gstin?: string | null) =>
  gstin && /^\d{2}/.test(gstin) ? GST_STATES[gstin.slice(0, 2)]?.name : undefined;

interface Party {
  name: string;
  gstin?: string;
  state?: string;
  /** The invoice number (sales) or the vendor's bill number (purchase). */
  number?: string;
}

export interface TallyExport {
  ledgers: TallyLedger[];
  vouchers: TallyVoucher[];
}

export async function loadTallyExport(orgId: string, from: string, to: string): Promise<TallyExport> {
  const entries = await db
    .select({
      id: journalEntries.id,
      date: journalEntries.date,
      sourceType: journalEntries.sourceType,
      sourceId: journalEntries.sourceId,
      narration: journalEntries.narration,
    })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.orgId, orgId),
        gte(journalEntries.date, istStart(from)),
        lt(journalEntries.date, istStart(nextDay(to))),
      ),
    )
    .orderBy(asc(journalEntries.date), asc(journalEntries.createdAt));
  if (entries.length === 0) return { ledgers: [], vouchers: [] };

  const lineRows = (
    await Promise.all(
      chunks(entries.map((e) => e.id)).map((ids) =>
        db
          .select({
            entryId: journalLines.entryId,
            debit: journalLines.debit,
            credit: journalLines.credit,
            code: chartOfAccounts.code,
            name: chartOfAccounts.name,
            type: chartOfAccounts.type,
          })
          .from(journalLines)
          .innerJoin(chartOfAccounts, eq(journalLines.accountId, chartOfAccounts.id))
          .where(inArray(journalLines.entryId, ids)),
      ),
    )
  ).flat();

  const parties = await loadParties(orgId, entries);

  const ledgers = new Map<string, TallyLedger>();
  const vouchers: TallyVoucher[] = [];
  for (const e of entries) {
    const party = e.sourceId ? parties.get(`${e.sourceType}:${e.sourceId}`) : undefined;
    const lines = lineRows
      .filter((l) => l.entryId === e.id)
      .map((l) => {
        const account = { code: l.code, name: l.name, type: l.type as AccountType };
        const group = tallyGroupFor(account);
        const debit = Number(l.debit);
        const credit = Number(l.credit);
        // Receivables and payables go to the customer's or vendor's own ledger.
        const toParty =
          party &&
          ((group === "Sundry Debtors" && (e.sourceType === "invoice" || e.sourceType === "payment")) ||
            (group === "Sundry Creditors" && (e.sourceType === "bill" || e.sourceType === "expense")));
        if (toParty) {
          const name = tallyLedgerName(party.name);
          if (!ledgers.has(name)) {
            ledgers.set(name, { name, parent: group, gstin: party.gstin, state: party.state });
          }
          return { ledger: name, group, debit, credit, isParty: true };
        }
        const name = tallyLedgerName(l.name);
        if (!ledgers.has(name)) {
          const gstDutyHead = group === "Duties & Taxes" ? gstDutyHeadFor(l.name) : undefined;
          ledgers.set(name, { name, parent: group, ...(gstDutyHead ? { gstDutyHead } : {}) });
        }
        return { ledger: name, group, debit, credit, isParty: false };
      })
      .filter((l) => l.debit > 0 || l.credit > 0);
    if (lines.length < 2) continue;

    const type = voucherTypeFor(e.sourceType, lines);
    const partyLine = lines.find((l) => l.isParty);
    const tradeVoucher = type === "Sales" || type === "Purchase";
    vouchers.push({
      id: e.id,
      date: istDate(e.date),
      type,
      ...(type === "Sales" && party?.number ? { number: party.number } : {}),
      ...(type === "Purchase" && party?.number ? { reference: party.number } : {}),
      ...(tradeVoucher && partyLine ? { party: partyLine.ledger } : {}),
      narration: `${e.narration} (FinAI ref ${e.id})`,
      lines: lines.map((l) => ({
        ledger: l.ledger,
        debit: l.debit,
        credit: l.credit,
        ...(tradeVoucher && l.isParty ? { isParty: true } : {}),
      })),
    });
  }

  const order = (l: TallyLedger) => `${l.parent}\u0000${l.name}`;
  return { ledgers: [...ledgers.values()].sort((a, b) => order(a).localeCompare(order(b))), vouchers };
}

/** The customer or vendor behind each entry, keyed "sourceType:sourceId". */
async function loadParties(
  orgId: string,
  entries: { sourceType: string; sourceId: string | null }[],
): Promise<Map<string, Party>> {
  const ids = (type: string) => [
    ...new Set(entries.filter((e) => e.sourceType === type && e.sourceId).map((e) => e.sourceId as string)),
  ];
  const [invoiceIds, paymentIds, expenseIds, billIds] = [
    ids("invoice"),
    ids("payment"),
    ids("expense"),
    ids("bill"),
  ];
  const out = new Map<string, Party>();

  const invoiceRows = invoiceIds.length
    ? await db
        .select({ id: invoices.id, number: invoices.number, contactId: invoices.contactId, contactName: invoices.contactName })
        .from(invoices)
        .where(and(eq(invoices.orgId, orgId), inArray(invoices.id, invoiceIds)))
    : [];
  const paymentRows = paymentIds.length
    ? await db
        .select({ id: payments.id, contactId: payments.contactId })
        .from(payments)
        .where(and(eq(payments.orgId, orgId), inArray(payments.id, paymentIds)))
    : [];
  const contactIds = [
    ...new Set([...invoiceRows, ...paymentRows].map((r) => r.contactId).filter((c): c is string => Boolean(c))),
  ];
  const contactRows = contactIds.length
    ? await db
        .select({ id: contacts.id, name: contacts.name, gstin: contacts.gstin, state: contacts.billingState })
        .from(contacts)
        .where(and(eq(contacts.orgId, orgId), inArray(contacts.id, contactIds)))
    : [];
  const contact = new Map(contactRows.map((c) => [c.id, c]));
  const fromContact = (id: string | null) => {
    const c = id ? contact.get(id) : undefined;
    const gstin = c?.gstin?.trim().toUpperCase() || undefined;
    return { gstin, state: c?.state?.trim() || stateOfGstin(gstin) };
  };

  for (const r of invoiceRows) {
    out.set(`invoice:${r.id}`, { name: r.contactName, number: r.number, ...fromContact(r.contactId) });
  }
  for (const r of paymentRows) {
    const c = r.contactId ? contact.get(r.contactId) : undefined;
    if (c) out.set(`payment:${r.id}`, { name: c.name, ...fromContact(r.contactId) });
  }

  if (expenseIds.length) {
    const rows = await db
      .select({ id: expenses.id, vendorName: expenses.vendorName, vendorGstin: expenses.vendorGstin })
      .from(expenses)
      .where(and(eq(expenses.orgId, orgId), inArray(expenses.id, expenseIds)));
    for (const r of rows) {
      if (!r.vendorName?.trim()) continue;
      const gstin = r.vendorGstin?.trim().toUpperCase() || undefined;
      out.set(`expense:${r.id}`, { name: r.vendorName.trim(), gstin, state: stateOfGstin(gstin) });
    }
  }

  if (billIds.length) {
    const rows = await db
      .select({ id: approvalQueue.id, payload: approvalQueue.payload })
      .from(approvalQueue)
      .where(and(eq(approvalQueue.orgId, orgId), inArray(approvalQueue.id, billIds)));
    for (const r of rows) {
      const inv = (r.payload as { invoice?: { vendorName?: string | null; vendorGstin?: string | null; invoiceNumber?: string | null } })
        ?.invoice;
      const name = inv?.vendorName?.trim();
      if (!name) continue;
      const gstin = inv?.vendorGstin?.trim().toUpperCase() || undefined;
      out.set(`bill:${r.id}`, {
        name,
        gstin,
        state: stateOfGstin(gstin),
        number: inv?.invoiceNumber?.trim() || undefined,
      });
    }
  }
  return out;
}

/** The two files' contents and what's in them. */
export async function tallyExportFiles(orgId: string, from: string, to: string) {
  const data = await loadTallyExport(orgId, from, to);
  return {
    ledgersXml: buildLedgersXml(data.ledgers),
    vouchersXml: buildVouchersXml(data.vouchers),
    ledgerCount: data.ledgers.length,
    voucherCount: data.vouchers.length,
  };
}
