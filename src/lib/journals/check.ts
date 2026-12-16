/**
 * Checks a journal entry before anything is looked up or posted: every line is
 * either a debit or a credit, amounts are positive rupees and paise, and the
 * debits equal the credits. Pure, so it's tested directly.
 */

export interface JournalLineInput {
  /** The account's name (or code), as the user or the chart of accounts has it. */
  account: string;
  debit?: number;
  credit?: number;
  description?: string;
}

export const toPaise = (rupees: number) => Math.round(rupees * 100);
export const fromPaise = (paise: number) => paise / 100;

/** The line's side and amount in paise, or null when it isn't one clear side. */
export function lineSide(
  line: JournalLineInput,
): { side: "debit" | "credit"; paise: number } | null {
  const debit = toPaise(line.debit ?? 0);
  const credit = toPaise(line.credit ?? 0);
  if (debit > 0 && credit === 0) return { side: "debit", paise: debit };
  if (credit > 0 && debit === 0) return { side: "credit", paise: credit };
  return null;
}

export function totalsInPaise(lines: JournalLineInput[]): { debit: number; credit: number } {
  let debit = 0;
  let credit = 0;
  for (const line of lines) {
    const s = lineSide(line);
    if (s?.side === "debit") debit += s.paise;
    if (s?.side === "credit") credit += s.paise;
  }
  return { debit, credit };
}

/** What's wrong with the entry, in words the model can act on. Empty when it's fine. */
export function checkJournalLines(lines: JournalLineInput[]): string[] {
  const problems: string[] = [];
  if (lines.length < 2) problems.push("A journal entry needs at least two lines.");

  lines.forEach((line, i) => {
    const label = `Line ${i + 1} (${line.account || "no account"})`;
    if (!line.account?.trim()) problems.push(`${label} has no account.`);
    if ((line.debit ?? 0) < 0 || (line.credit ?? 0) < 0) {
      problems.push(
        `${label} has a negative amount. Use a positive amount on the other side instead.`,
      );
    } else if (!lineSide(line)) {
      problems.push(
        `${label} must have either a debit or a credit above zero, not both or neither.`,
      );
    }
  });

  const { debit, credit } = totalsInPaise(lines);
  if (debit === 0 || credit === 0) {
    problems.push("A journal entry needs at least one debit and one credit.");
  } else if (debit !== credit) {
    problems.push(
      `Debits (₹${fromPaise(debit).toFixed(2)}) and credits (₹${fromPaise(credit).toFixed(2)}) don't match.`,
    );
  }
  return problems;
}
