import * as XLSX from "xlsx";
import type { StatementLine } from "@/lib/db/schema";

/**
 * Reading a bank or credit card statement file (Excel, CSV or the bank's
 * "delimited" text download) into transaction lines. Indian banks all lay the
 * file out a little differently, so the transaction table is found by its
 * column headings rather than by position. Dates are read day-first, as Indian
 * statements print them.
 */

export type { StatementLine };

export type BalanceCheck = "ok" | "mismatch" | "none";

export interface ParsedStatement {
  lines: StatementLine[];
  from: string;
  to: string;
  /** Last four digits of the account number printed on the statement. */
  accountLast4?: string;
  /** ok: every running balance adds up; none: the statement prints no balances. */
  balanceCheck: BalanceCheck;
}

export type StatementResult =
  | { ok: true; statement: ParsedStatement }
  | { ok: false; reason: string };

/** More lines than this in one file is a year or more of a busy account: ask for less. */
export const MAX_STATEMENT_LINES = 3000;

const SEND_DOWNLOAD =
  "Please send the statement exactly as downloaded from net banking (Excel, CSV or PDF).";

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function isoDate(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (y < 2000 || y > 2099 || m < 1 || m > 12 || d < 1) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCMonth() !== m - 1) return null; // 31 Feb and the like
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** A statement date as YYYY-MM-DD, or null if the cell isn't a date. Day first, never month first. */
export function parseStatementDate(value: unknown): string | null {
  if (typeof value === "number") {
    // An Excel date: a day count from 1900. Read it without time zones.
    if (value < 30000 || value > 80000) return null;
    const d = XLSX.SSF.parse_date_code(value);
    return d ? isoDate(d.y, d.m, d.d) : null;
  }
  const s = String(value ?? "").trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (m) return isoDate(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/);
  if (m) return isoDate(+m[3], +m[2], +m[1]);
  m = s.match(/^(\d{1,2})[\s/.-]*([A-Za-z]{3,9})[\s/.,-]*(\d{4}|\d{2})\b/);
  if (m) {
    const month = MONTHS[m[2].slice(0, 3).toLowerCase()];
    return month ? isoDate(+m[3], month, +m[1]) : null;
  }
  return null;
}

/** An amount cell: "1,23,456.50", "₹500", "(200.00)", "1,000.00 Cr". */
export function parseAmount(value: unknown): { value: number; side?: "dr" | "cr" } | null {
  if (typeof value === "number") return Number.isFinite(value) ? { value } : null;
  let s = String(value ?? "").trim();
  if (!s) return null;
  let side: "dr" | "cr" | undefined;
  const sideMatch = s.match(/\s*\(?(?<![a-z])(cr|dr)\.?\)?$/i);
  if (sideMatch) {
    side = sideMatch[1].toLowerCase() as "dr" | "cr";
    s = s.slice(0, sideMatch.index);
  }
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/₹|inr|rs\.?|,|\s/gi, "");
  if (s.startsWith("-")) {
    negative = true;
    s = s.slice(1);
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return { value: negative ? -n : n, side };
}

interface Columns {
  date: number;
  out?: number;
  in?: number;
  amount?: number;
  side?: number;
  description?: number;
  reference?: number;
  balance?: number;
}

const norm = (v: unknown) =>
  String(v ?? "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");

type Field = Exclude<keyof Columns, "date">;

/** Which column a heading names, if any. Order matters: "Dr/Cr" is a side, not a debit. */
const FIELD_TESTS: [Field, (h: string) => boolean][] = [
  [
    "side",
    (h) =>
      /^(drcr|crdr|debitcredit|creditdebit|type|txntype|drcrindicator|crdrindicator|indicator)$/.test(
        h,
      ),
  ],
  ["balance", (h) => h.includes("balance") || h === "bal" || h === "balinr"],
  [
    "out",
    (h) =>
      h.startsWith("withdrawal") ||
      (h.startsWith("debit") && !h.includes("credit")) ||
      /^(dr|drinr|dramount|dramt|paidout|moneyout)$/.test(h),
  ],
  [
    "in",
    (h) =>
      h.startsWith("deposit") ||
      (h.startsWith("credit") && !h.includes("debit")) ||
      /^(cr|crinr|cramount|cramt|paidin|moneyin)$/.test(h),
  ],
  [
    "amount",
    (h) =>
      /^(amount|amt|amountinr|amountrs|txnamount|txnamt|transactionamount|transactionamt)$/.test(h),
  ],
  [
    "reference",
    (h) =>
      /^(chq|cheque|ref|reference|utr|instrument)/.test(h) ||
      h.includes("refno") ||
      h.includes("chqno") ||
      h.includes("chequeno"),
  ],
  ["description", (h) => /narration|description|particulars|remarks|details/.test(h)],
];

function dateScore(h: string): number {
  if (
    /^(date|txndate|trandate|transdate|transactiondate|postingdate|postdate|bookingdate|txndt|trandt|dt)$/.test(
      h,
    )
  )
    return 2;
  if (/^value(date|dt)$/.test(h)) return 1;
  return 0;
}

/** The columns of a transaction table, if this row is its heading. */
export function findColumns(row: unknown[]): Columns | null {
  const found: Partial<Columns> = {};
  let bestDate = 0;
  row.forEach((cell, i) => {
    const h = norm(cell);
    if (!h) return;
    const score = dateScore(h);
    if (score > bestDate) {
      bestDate = score;
      found.date = i;
      return;
    }
    if (score) return;
    for (const [field, test] of FIELD_TESTS) {
      if (found[field] === undefined && test(h)) {
        found[field] = i;
        return;
      }
    }
  });
  if (found.date === undefined) return null;
  const hasInOut = found.in !== undefined && found.out !== undefined;
  if (!hasInOut && found.amount === undefined) return null;
  return found as Columns;
}

/** Last four digits of the account number in the lines above the table. */
export function findAccountLast4(rows: unknown[][]): string | undefined {
  for (const row of rows) {
    const text = row.map((c) => String(c ?? "")).join(" ");
    const m = text.match(
      /\b(?:account|a\/c|acct)\.?\s*(?:no|number|num)?\.?\s*[:\-#]?\s*([0-9Xx*][0-9Xx*\s-]{5,})/i,
    );
    const digits = m?.[1].replace(/\D/g, "") ?? "";
    if (digits.length >= 4) return digits.slice(-4);
  }
  return undefined;
}

const cellText = (v: unknown) =>
  String(v ?? "")
    .replace(/\s+/g, " ")
    .trim();

/** Which way a "Dr/Cr" or "Type" cell says the money went. */
function sideOf(v: unknown): "in" | "out" | null {
  const s = norm(v);
  if (s.startsWith("dr") || s.startsWith("debit") || s.startsWith("withdraw")) return "out";
  if (s.startsWith("cr") || s.startsWith("credit") || s.startsWith("deposit")) return "in";
  return null;
}

/** Turn a sheet's rows (as SheetJS gives them) into statement lines. */
export function parseStatementRows(rows: unknown[][], today: string): StatementResult {
  const headerAt = rows.slice(0, 80).findIndex((r) => findColumns(r) !== null);
  if (headerAt < 0) {
    return {
      ok: false,
      reason: `I couldn't find the transaction table in that file. ${SEND_DOWNLOAD}`,
    };
  }
  const c = findColumns(rows[headerAt]) as Columns;

  const lines: StatementLine[] = [];
  let unclear = 0;
  for (const row of rows.slice(headerAt + 1)) {
    const date = parseStatementDate(row[c.date]);
    if (!date) {
      // A narration that runs onto the next row, with nothing else on it.
      const extra = c.description !== undefined ? cellText(row[c.description]) : "";
      const othersEmpty = row.every((v, i) => i === c.description || cellText(v) === "");
      const last = lines.at(-1);
      if (extra && othersEmpty && last && last.description.length < 500) {
        last.description = `${last.description} ${extra}`.trim();
      }
      continue;
    }

    let amount = 0;
    let direction: "in" | "out" | null = null;
    if (c.in !== undefined && c.out !== undefined) {
      const out = Math.abs(parseAmount(row[c.out])?.value ?? 0);
      const inn = Math.abs(parseAmount(row[c.in])?.value ?? 0);
      if (out > 0 && inn > 0) {
        unclear++;
        continue;
      }
      if (out > 0) [amount, direction] = [out, "out"];
      else if (inn > 0) [amount, direction] = [inn, "in"];
    } else if (c.amount !== undefined) {
      const a = parseAmount(row[c.amount]);
      if (a && a.value !== 0) {
        amount = Math.abs(a.value);
        direction =
          (c.side !== undefined ? sideOf(row[c.side]) : null) ??
          (a.side === "dr" ? "out" : a.side === "cr" ? "in" : null) ??
          (a.value < 0 ? "out" : null);
        if (!direction) {
          unclear++;
          continue;
        }
      }
    }
    if (!direction || !(amount > 0)) continue; // a zero line, or a balance brought forward

    const line: StatementLine = {
      date,
      amount: Math.round(amount * 100) / 100,
      direction,
      description: c.description !== undefined ? cellText(row[c.description]).slice(0, 500) : "",
    };
    const reference = c.reference !== undefined ? cellText(row[c.reference]) : "";
    if (reference && !/^0+$/.test(reference)) line.reference = reference.slice(0, 100);
    if (c.balance !== undefined) {
      const b = parseAmount(row[c.balance]);
      if (b) line.balance = b.side === "dr" ? -Math.abs(b.value) : b.value;
    }
    lines.push(line);
  }

  if (unclear > 0) {
    return {
      ok: false,
      reason: `I couldn't tell which way the money went on ${unclear} line${unclear === 1 ? "" : "s"}. ${SEND_DOWNLOAD}`,
    };
  }
  return finishStatement(lines, findAccountLast4(rows.slice(0, headerAt)), today);
}

const paise = (rupees: number) => Math.round(rupees * 100);

/**
 * Do the printed running balances add up, line by line? Tries the order the
 * statement prints (oldest or newest first) and, for a card, balances that
 * grow with spending.
 */
export function checkBalances(lines: StatementLine[]): BalanceCheck {
  if (!lines.length || lines.some((l) => l.balance === undefined)) return "none";
  const fits = (seq: StatementLine[], sign: 1 | -1) =>
    seq.every(
      (l, i) =>
        i === 0 ||
        paise(seq[i - 1].balance as number) +
          sign * (l.direction === "in" ? 1 : -1) * paise(l.amount) ===
          paise(l.balance as number),
    );
  const reversed = [...lines].reverse();
  return fits(lines, 1) || fits(reversed, 1) || fits(lines, -1) || fits(reversed, -1)
    ? "ok"
    : "mismatch";
}

/** Checks shared by every file type, and the statement's date range. */
export function finishStatement(
  lines: StatementLine[],
  accountLast4: string | undefined,
  today: string,
): StatementResult {
  if (!lines.length) {
    return {
      ok: false,
      reason: `I found the statement but no transactions in it. ${SEND_DOWNLOAD}`,
    };
  }
  if (lines.length > MAX_STATEMENT_LINES) {
    return {
      ok: false,
      reason: `That statement has ${lines.length} transactions. Please send up to ${MAX_STATEMENT_LINES} at a time, for example one quarter.`,
    };
  }
  const dates = lines.map((l) => l.date).sort();
  const from = dates[0];
  const to = dates[dates.length - 1];
  if (to > today) {
    return {
      ok: false,
      reason: `Some dates in that file are after today, so I may be reading them wrong. ${SEND_DOWNLOAD}`,
    };
  }
  const balanceCheck = checkBalances(lines);
  if (balanceCheck === "mismatch") {
    return {
      ok: false,
      reason: `The running balance in that file doesn't add up line by line, so some transactions may be missing or misread. ${SEND_DOWNLOAD}`,
    };
  }
  return { ok: true, statement: { lines, from, to, accountLast4, balanceCheck } };
}

/** An Excel, CSV or delimited-text statement. */
export function parseStatementSheet(buffer: Buffer, today: string): StatementResult {
  let book: XLSX.WorkBook;
  try {
    // raw: keep text files' cells as typed, so "01/12/26" stays day-first.
    book = XLSX.read(buffer, { type: "buffer", raw: true, cellDates: false });
  } catch {
    return { ok: false, reason: `I couldn't open that file. ${SEND_DOWNLOAD}` };
  }
  let firstFailure: StatementResult | null = null;
  for (const name of book.SheetNames) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name], {
      header: 1,
      raw: true,
      defval: "",
      blankrows: false,
    });
    const result = parseStatementRows(rows, today);
    if (result.ok) return result;
    firstFailure ??= result;
  }
  return firstFailure ?? { ok: false, reason: `That file is empty. ${SEND_DOWNLOAD}` };
}
