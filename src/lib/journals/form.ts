/**
 * The portal's New journal form as plain data: amounts as typed, accounts as
 * picked. It becomes the same input the WhatsApp journal tool drafts from, so
 * an entry made on the web is checked, held and posted exactly like one made
 * in the chat. Pure, so it's tested directly.
 */

import { type NewAccountKind, normaliseName } from "./accounts";
import { checkJournalLines, fromPaise, toPaise } from "./check";
import type { JournalDraftInput, JournalPayload } from "./drafts";

export interface FormLine {
  key: string;
  /** An account from the chart of accounts, or the name of one to open. */
  account: string;
  /** null: an existing account. "": a new one whose kind isn't picked yet. */
  newKind: NewAccountKind | "" | null;
  debit: string;
  credit: string;
  description: string;
}

export interface JournalForm {
  date: string;
  narration: string;
  reference: string;
  lines: FormLine[];
}

/** What each kind of new account is for, in the words the form shows. */
export const NEW_KIND_LABELS: Record<NewAccountKind, string> = {
  prepaid: "Wallet, advance or prepaid",
  current_asset: "Other current asset",
  fixed_asset: "Fixed asset (equipment, furniture)",
  current_liability: "Owed soon (current liability)",
  long_term_liability: "Loan or long-term liability",
  equity: "Owner’s capital or drawings",
  income: "Income",
  expense: "Expense",
};

/** Today in India, YYYY-MM-DD. */
export function indiaToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
}

/** "1,250.50" or "₹ 500" in rupees; "" is 0; anything else is null. */
export function parseAmount(raw: string): number | null {
  const s = raw.replace(/[₹,\s]/g, "");
  if (s === "") return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return Number(s);
}

const isBlank = (l: FormLine) =>
  !l.account.trim() && !l.debit.trim() && !l.credit.trim() && !l.description.trim();

/** The lines the user has started; untouched rows are ignored. */
export function filledLines(lines: FormLine[]): FormLine[] {
  return lines.filter((l) => !isBlank(l));
}

/** Debits, credits and the gap between them, in rupees (summed in paise). */
export function formTotals(lines: FormLine[]): {
  debit: number;
  credit: number;
  difference: number;
} {
  let debit = 0;
  let credit = 0;
  for (const l of lines) {
    debit += toPaise(parseAmount(l.debit) ?? 0);
    credit += toPaise(parseAmount(l.credit) ?? 0);
  }
  return {
    debit: fromPaise(debit),
    credit: fromPaise(credit),
    difference: fromPaise(debit - credit),
  };
}

/** A held draft back in the form, to edit it before it's posted. */
export function formFromDraft(
  draft: Pick<JournalPayload, "date" | "narration" | "reference" | "lines">,
): JournalForm {
  return {
    date: draft.date,
    narration: draft.narration,
    reference: draft.reference ?? "",
    lines: draft.lines.map((l, i) => ({
      key: `d${i}`,
      account: l.accountName,
      newKind: l.accountId ? null : (l.newKind ?? ""),
      debit: l.debit > 0 ? String(l.debit) : "",
      credit: l.credit > 0 ? String(l.credit) : "",
      description: l.description ?? "",
    })),
  };
}

/** The form as the journal tool's input. */
export function toDraftInput(form: JournalForm): JournalDraftInput {
  const lines = filledLines(form.lines);
  const opening = new Map<string, { name: string; kind: NewAccountKind }>();
  for (const l of lines) {
    if (l.newKind && l.account.trim()) {
      opening.set(normaliseName(l.account), { name: l.account.trim(), kind: l.newKind });
    }
  }
  return {
    date: form.date || undefined,
    narration: form.narration.trim(),
    reference: form.reference.trim() || undefined,
    lines: lines.map((l) => {
      const debit = parseAmount(l.debit) ?? 0;
      const credit = parseAmount(l.credit) ?? 0;
      return {
        account: l.account.trim(),
        ...(debit > 0 ? { debit } : {}),
        ...(credit > 0 ? { credit } : {}),
        ...(l.description.trim() ? { description: l.description.trim() } : {}),
      };
    }),
    newAccounts: opening.size ? [...opening.values()] : undefined,
  };
}

/**
 * What stops the form being reviewed, in plain words. Empty when it's fine.
 * `known` holds the chart's account names, normalised, so a name typed but not
 * picked is caught here rather than guessed at.
 */
export function formProblems(form: JournalForm, known: Set<string>): string[] {
  const problems: string[] = [];
  if (!form.narration.trim()) problems.push("Add a narration: what the entry is for.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) problems.push("Pick the entry’s date.");

  const lines = filledLines(form.lines);
  lines.forEach((l, i) => {
    const label = `Line ${i + 1}`;
    if (parseAmount(l.debit) === null || parseAmount(l.credit) === null) {
      problems.push(`${label}: amounts are numbers in rupees, with up to 2 decimals.`);
    }
    const name = l.account.trim();
    if (!name) return;
    if (l.newKind === "") {
      problems.push(`${label}: pick what kind of account “${name}” is.`);
    } else if (l.newKind === null && !known.has(normaliseName(name))) {
      problems.push(`${label}: pick “${name}” from the list, or open it as a new account.`);
    }
  });
  if (problems.length) return problems;
  return checkJournalLines(toDraftInput(form).lines);
}
