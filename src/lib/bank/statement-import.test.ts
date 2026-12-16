import { describe, expect, it } from "vitest";
import type { ZohoBankAccount } from "@/lib/zoho/types";
import type { StatementLine } from "./statement";
import { pickAccount, skipExisting, toZohoStatement } from "./statement-import";
import { describeStatement, statementFileKind } from "./statement-upload";

const account = (id: string, number?: string): ZohoBankAccount => ({
  account_id: id,
  account_name: `Bank ${id}`,
  account_type: "bank",
  account_number: number,
  balance: 0,
});

describe("pickAccount", () => {
  const hdfc = account("1", "XXXXXXXXXX5678");
  const icici = account("2", "000405001234");

  it("asks even when there's only one account, unless the number matches", () => {
    expect(pickAccount([hdfc], undefined, null)).toEqual({ kind: "choose" });
    expect(pickAccount([hdfc], undefined, "1234")).toEqual({ kind: "choose" });
    expect(pickAccount([hdfc], undefined, "5678")).toEqual({ kind: "account", account: hdfc });
  });

  it("matches the account number printed on the statement", () => {
    expect(pickAccount([hdfc, icici], undefined, "5678")).toEqual({
      kind: "account",
      account: hdfc,
    });
  });

  it("asks when it can't tell", () => {
    expect(pickAccount([hdfc, icici], undefined, null)).toEqual({ kind: "choose" });
    expect(pickAccount([hdfc, icici], undefined, "9999")).toEqual({ kind: "choose" });
  });

  it("takes the account the user picked, and only a real one", () => {
    expect(pickAccount([hdfc, icici], "2", "5678")).toEqual({ kind: "account", account: icici });
    expect(pickAccount([hdfc, icici], "3")).toEqual({ kind: "unknown_id" });
  });
});

const line = (date: string, direction: "in" | "out", amount: number): StatementLine => ({
  date,
  direction,
  amount,
  description: "x",
});

describe("skipExisting", () => {
  it("leaves out lines Zoho already has, counting repeats", () => {
    const lines = [
      line("2026-12-01", "in", 500),
      line("2026-12-01", "in", 500),
      line("2026-12-01", "out", 500),
      line("2026-12-02", "out", 8200.5),
    ];
    const existing = [
      { date: "2026-12-01", direction: "in" as const, amount: "500.00" },
      { date: "2026-12-02", direction: "out" as const, amount: "8200.50" },
    ];
    expect(skipExisting(lines, existing)).toEqual({
      fresh: [line("2026-12-01", "in", 500), line("2026-12-01", "out", 500)],
      skipped: 2,
    });
  });
});

describe("toZohoStatement", () => {
  it("writes the lines from the bank's side: credit is money in", () => {
    const body = toZohoStatement(
      "acc1",
      [
        { ...line("2026-12-05", "out", 60000), reference: "CHQ 12" },
        line("2026-12-01", "in", 120000),
      ],
      "finai-u1-1",
    );
    expect(body).toEqual({
      account_id: "acc1",
      start_date: "2026-12-01",
      end_date: "2026-12-05",
      transactions: [
        {
          transaction_id: "finai-u1-1-1",
          date: "2026-12-05",
          debit_or_credit: "debit",
          amount: 60000,
          description: "x",
          reference_number: "CHQ 12",
        },
        {
          transaction_id: "finai-u1-1-2",
          date: "2026-12-01",
          debit_or_credit: "credit",
          amount: 120000,
          description: "x",
        },
      ],
    });
  });
});

describe("statementFileKind", () => {
  it("knows statement files by type or name", () => {
    expect(statementFileKind("application/pdf")).toBe("pdf");
    expect(statementFileKind("application/vnd.ms-excel", "Acct_Statement.xls")).toBe("sheet");
    expect(
      statementFileKind("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    ).toBe("sheet");
    expect(statementFileKind("text/csv")).toBe("sheet");
    expect(statementFileKind("application/octet-stream", "statement.CSV")).toBe("sheet");
    expect(statementFileKind("application/msword", "letter.doc")).toBeNull();
    expect(statementFileKind("image/jpeg", "bill.jpg")).toBeNull();
  });
});

describe("describeStatement", () => {
  it("sums up what was read", () => {
    expect(
      describeStatement({
        lines: [line("2026-12-01", "in", 120000), line("2026-12-02", "out", 8200.5)],
        from: "2026-12-01",
        to: "2026-12-02",
        accountLast4: "5678",
        balanceCheck: "ok",
      }),
    ).toBe(
      "2 transactions from 1–2 Dec 2026; ₹1,20,000 in and ₹8,200.50 out; account number ending 5678; the running balances add up",
    );
  });
});
