import { describe, expect, it } from "vitest";
import { normaliseName } from "./accounts";
import {
  type FormLine,
  formProblems,
  formTotals,
  indiaToday,
  type JournalForm,
  parseAmount,
  toDraftInput,
} from "./form";

const line = (over: Partial<FormLine>): FormLine => ({
  key: Math.random().toString(36).slice(2),
  account: "",
  newKind: null,
  debit: "",
  credit: "",
  description: "",
  ...over,
});

const known = new Set(["Travel Expense", "HDFC Current", "Uber Wallet"].map(normaliseName));

const uberRides = (over: Partial<JournalForm> = {}): JournalForm => ({
  date: "2026-12-17",
  narration: " Uber rides paid from Uber wallet ",
  reference: "",
  lines: [
    line({ account: "Travel Expense", debit: "275" }),
    line({ account: "Uber Wallet", credit: "₹ 275.00" }),
    line({}),
  ],
  ...over,
});

describe("the New journal form", () => {
  it("reads amounts the way people type them", () => {
    expect(parseAmount("1,250.50")).toBe(1250.5);
    expect(parseAmount("₹ 500")).toBe(500);
    expect(parseAmount("")).toBe(0);
    expect(parseAmount("12.345")).toBeNull();
    expect(parseAmount("-5")).toBeNull();
    expect(parseAmount("five")).toBeNull();
  });

  it("adds up in paise, so 0.1 + 0.2 balances 0.3", () => {
    const totals = formTotals([
      line({ debit: "0.1" }),
      line({ debit: "0.2" }),
      line({ credit: "0.3" }),
    ]);
    expect(totals).toEqual({ debit: 0.3, credit: 0.3, difference: 0 });
  });

  it("turns the form into the journal tool's input, leaving out empty rows", () => {
    expect(toDraftInput(uberRides())).toEqual({
      date: "2026-12-17",
      narration: "Uber rides paid from Uber wallet",
      reference: undefined,
      lines: [
        { account: "Travel Expense", debit: 275 },
        { account: "Uber Wallet", credit: 275 },
      ],
      newAccounts: undefined,
    });
    expect(formProblems(uberRides(), known)).toEqual([]);
  });

  it("opens a new account once, however many lines use it", () => {
    const input = toDraftInput(
      uberRides({
        lines: [
          line({ account: "Rapido Wallet", newKind: "prepaid", debit: "500" }),
          line({ account: "HDFC Current", credit: "500" }),
          line({ account: "Travel Expense", debit: "120", description: "Two rides" }),
          line({ account: "rapido wallet", newKind: "prepaid", credit: "120" }),
        ],
      }),
    );
    expect(input.newAccounts).toEqual([{ name: "rapido wallet", kind: "prepaid" }]);
    expect(input.lines[2]).toEqual({
      account: "Travel Expense",
      debit: 120,
      description: "Two rides",
    });
  });

  it("asks for what's missing before anything is drafted", () => {
    const form = uberRides({
      narration: " ",
      lines: [
        line({ account: "Travel Expens", debit: "275" }),
        line({ account: "Ola Money", newKind: "", credit: "27O" }),
      ],
    });
    expect(formProblems(form, known)).toEqual([
      "Add a narration: what the entry is for.",
      "Line 1: pick “Travel Expens” from the list, or open it as a new account.",
      "Line 2: amounts are numbers in rupees, with up to 2 decimals.",
      "Line 2: pick what kind of account “Ola Money” is.",
    ]);
  });

  it("says when debits and credits don't match", () => {
    const form = uberRides({
      lines: [
        line({ account: "Travel Expense", debit: "275" }),
        line({ account: "Uber Wallet", credit: "250" }),
      ],
    });
    expect(formProblems(form, known)).toEqual([
      "Debits (₹275.00) and credits (₹250.00) don't match.",
    ]);
  });

  it("dates entries in India's time zone", () => {
    // 20:00 UTC on 16 Dec is already 17 Dec in India.
    expect(indiaToday(new Date("2026-12-16T20:00:00Z"))).toBe("2026-12-17");
  });
});
