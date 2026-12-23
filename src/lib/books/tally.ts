/**
 * FinAI's books as TallyPrime import files (XML). Two files, imported in this
 * order in TallyPrime (Gateway of Tally → Import → Masters, then Transactions):
 *
 *   1. Ledgers: every account the entries use, under Tally's own groups, plus a
 *      ledger per customer and vendor (Sundry Debtors / Sundry Creditors).
 *   2. Vouchers: each entry as a Sales, Purchase, Payment, Receipt, Contra or
 *      Journal voucher, in accounting voucher view.
 *
 * Pure functions: tally-export.ts reads the books and calls these.
 */

export type AccountType = "asset" | "liability" | "income" | "expense" | "equity";

export interface TallyAccount {
  code: string;
  name: string;
  type: AccountType;
}

export type GstDutyHead = "Central Tax" | "State Tax" | "Integrated Tax";

export interface TallyLedger {
  name: string;
  /** One of Tally's predefined groups. */
  parent: string;
  gstDutyHead?: GstDutyHead;
  gstin?: string;
  state?: string;
}

export type TallyVoucherType = "Sales" | "Purchase" | "Payment" | "Receipt" | "Contra" | "Journal";

export interface TallyVoucherLine {
  ledger: string;
  debit: number;
  credit: number;
  /** The customer or vendor in a Sales or Purchase voucher. */
  isParty?: boolean;
}

export interface TallyVoucher {
  /** FinAI's entry id: Tally's REMOTEID, so importing the same entry again updates it. */
  id: string;
  /** YYYY-MM-DD */
  date: string;
  type: TallyVoucherType;
  /** The invoice number, for a Sales voucher. */
  number?: string;
  /** The vendor's bill number, for a Purchase voucher. */
  reference?: string;
  party?: string;
  narration: string;
  lines: TallyVoucherLine[];
}

/** Tally's predefined groups and ledgers: a FinAI ledger can't take one of these names. */
const TALLY_RESERVED = new Set(
  [
    "Bank Accounts",
    "Bank OD A/c",
    "Branch / Divisions",
    "Capital Account",
    "Cash-in-Hand",
    "Current Assets",
    "Current Liabilities",
    "Deposits (Asset)",
    "Direct Expenses",
    "Direct Incomes",
    "Duties & Taxes",
    "Fixed Assets",
    "Indirect Expenses",
    "Indirect Incomes",
    "Investments",
    "Loans & Advances (Asset)",
    "Loans (Liability)",
    "Misc. Expenses (ASSET)",
    "Provisions",
    "Purchase Accounts",
    "Reserves & Surplus",
    "Retained Earnings",
    "Sales Accounts",
    "Secured Loans",
    "Stock-in-Hand",
    "Sundry Creditors",
    "Sundry Debtors",
    "Suspense A/c",
    "Unsecured Loans",
    "Cash",
    "Profit & Loss A/c",
  ].map((n) => n.toLowerCase()),
);

/** The name FinAI's account gets in Tally: its own, unless Tally already uses it. */
export function tallyLedgerName(name: string): string {
  const clean = name.trim().replace(/\s+/g, " ");
  return TALLY_RESERVED.has(clean.toLowerCase()) ? `${clean} - FinAI` : clean;
}

/**
 * The Tally group for a FinAI account, from its code (FinAI's chart of
 * accounts numbers them by kind; accounts a user adds get a code under
 * their parent), else from its type.
 */
export function tallyGroupFor(account: TallyAccount): string {
  const n = /^\d{4}$/.test(account.code) ? Number(account.code) : Number.NaN;
  if (!Number.isNaN(n)) {
    if (n >= 1100 && n < 1200) return /cash/i.test(account.name) ? "Cash-in-Hand" : "Bank Accounts";
    if (n >= 1200 && n < 1300) return "Sundry Debtors";
    if (n >= 1300 && n < 1500) return "Loans & Advances (Asset)";
    if (n >= 1500 && n < 1600) return "Duties & Taxes";
    if (n >= 1900 && n < 2000) return "Fixed Assets";
    if (n >= 1000 && n < 2000) return "Current Assets";
    if (n >= 2100 && n < 2200) return "Sundry Creditors";
    if (n >= 2200 && n < 2400) return "Duties & Taxes";
    if ((n >= 2600 && n < 2700) || (n >= 2900 && n < 3000)) return "Loans (Liability)";
    if (n >= 2000 && n < 3000) return "Current Liabilities";
    if (n >= 3200 && n < 3400) return "Reserves & Surplus";
    if (n >= 3000 && n < 4000) return "Capital Account";
    if (n >= 4900 && n < 5000) return "Indirect Incomes";
    if (n >= 4000 && n < 5000) return "Sales Accounts";
    if (n >= 5000 && n < 6000) return "Direct Expenses";
    if (n >= 6000) return "Indirect Expenses";
  }
  return {
    asset: "Current Assets",
    liability: "Current Liabilities",
    income: "Indirect Incomes",
    expense: "Indirect Expenses",
    equity: "Capital Account",
  }[account.type];
}

/** A GST ledger's duty head in Tally, from its name. */
export function gstDutyHeadFor(name: string): GstDutyHead | undefined {
  if (/\bIGST\b/i.test(name)) return "Integrated Tax";
  if (/\bCGST\b/i.test(name)) return "Central Tax";
  if (/\b(SGST|UTGST)\b/i.test(name)) return "State Tax";
  return undefined;
}

const CASH_OR_BANK = new Set(["Cash-in-Hand", "Bank Accounts"]);

/**
 * The voucher type for an entry. A sales invoice is a Sales voucher and a
 * vendor bill a Purchase voucher. Otherwise it depends on cash and bank:
 * money only moving between them is Contra, money leaving is Payment, money
 * coming in is Receipt, and none at all is a Journal.
 */
export function voucherTypeFor(
  source: string,
  lines: { group: string; debit: number; credit: number }[],
): TallyVoucherType {
  if (source === "invoice") return "Sales";
  if (source === "bill") return "Purchase";
  const cash = lines.filter((l) => CASH_OR_BANK.has(l.group));
  if (cash.length === 0) return "Journal";
  if (cash.length === lines.length) return "Contra";
  const net = cash.reduce((s, l) => s + l.debit - l.credit, 0);
  return net < 0 ? "Payment" : "Receipt";
}

/** Text for XML, with anything outside plain ASCII as a character reference. */
export function xmlText(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/[^\x20-\x7E]/g, (c) => {
      const cp = c.codePointAt(0) ?? 32;
      return cp < 0x20 ? " " : `&#${cp};`;
    });
}

const tallyDate = (d: string) => d.replace(/-/g, "");
const amount = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

function envelope(report: "All Masters" | "Vouchers", messages: string[]): string {
  return [
    "<ENVELOPE>",
    " <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>",
    " <BODY>",
    "  <IMPORTDATA>",
    `   <REQUESTDESC><REPORTNAME>${report}</REPORTNAME></REQUESTDESC>`,
    "   <REQUESTDATA>",
    ...messages.map((m) => `    <TALLYMESSAGE xmlns:UDF="TallyUDF">\n${m}\n    </TALLYMESSAGE>`),
    "   </REQUESTDATA>",
    "  </IMPORTDATA>",
    " </BODY>",
    "</ENVELOPE>",
    "",
  ].join("\n");
}

export function buildLedgersXml(ledgers: TallyLedger[]): string {
  return envelope(
    "All Masters",
    ledgers.map((l) => {
      const name = xmlText(l.name);
      const tags = [
        `     <LEDGER NAME="${name}" ACTION="Create">`,
        `      <NAME.LIST><NAME>${name}</NAME></NAME.LIST>`,
        `      <PARENT>${xmlText(l.parent)}</PARENT>`,
        "      <ISBILLWISEON>No</ISBILLWISEON>",
      ];
      if (l.gstDutyHead) {
        tags.push("      <TAXTYPE>GST</TAXTYPE>", `      <GSTDUTYHEAD>${l.gstDutyHead}</GSTDUTYHEAD>`);
      }
      if (l.gstin) {
        tags.push(
          "      <GSTREGISTRATIONTYPE>Regular</GSTREGISTRATIONTYPE>",
          `      <PARTYGSTIN>${xmlText(l.gstin)}</PARTYGSTIN>`,
        );
      }
      if (l.state) {
        tags.push("      <COUNTRYNAME>India</COUNTRYNAME>", `      <LEDSTATENAME>${xmlText(l.state)}</LEDSTATENAME>`);
      }
      tags.push("     </LEDGER>");
      return tags.join("\n");
    }),
  );
}

export function buildVouchersXml(vouchers: TallyVoucher[]): string {
  return envelope(
    "Vouchers",
    vouchers.map((v) => {
      const tags = [
        `     <VOUCHER REMOTEID="finai-${xmlText(v.id)}" VCHTYPE="${v.type}" ACTION="Create" OBJVIEW="Accounting Voucher View">`,
        `      <DATE>${tallyDate(v.date)}</DATE>`,
        `      <VOUCHERTYPENAME>${v.type}</VOUCHERTYPENAME>`,
      ];
      if (v.number) tags.push(`      <VOUCHERNUMBER>${xmlText(v.number)}</VOUCHERNUMBER>`);
      if (v.reference) tags.push(`      <REFERENCE>${xmlText(v.reference)}</REFERENCE>`);
      if (v.party) tags.push(`      <PARTYLEDGERNAME>${xmlText(v.party)}</PARTYLEDGERNAME>`);
      tags.push(
        "      <PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>",
        `      <NARRATION>${xmlText(v.narration)}</NARRATION>`,
      );
      for (const l of v.lines) {
        const debit = l.debit > 0;
        tags.push(
          "      <ALLLEDGERENTRIES.LIST>",
          `       <LEDGERNAME>${xmlText(l.ledger)}</LEDGERNAME>`,
          `       <ISDEEMEDPOSITIVE>${debit ? "Yes" : "No"}</ISDEEMEDPOSITIVE>`,
          ...(l.isParty ? ["       <ISPARTYLEDGER>Yes</ISPARTYLEDGER>"] : []),
          // Tally writes a debit as a negative amount and a credit as a positive one.
          `       <AMOUNT>${debit ? `-${amount(l.debit)}` : amount(l.credit)}</AMOUNT>`,
          "      </ALLLEDGERENTRIES.LIST>",
        );
      }
      tags.push("     </VOUCHER>");
      return tags.join("\n");
    }),
  );
}
