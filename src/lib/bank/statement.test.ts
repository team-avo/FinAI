import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import {
  checkBalances,
  findColumns,
  parseAmount,
  parseStatementDate,
  parseStatementRows,
  parseStatementSheet,
  type StatementLine,
} from "./statement";

const TODAY = "2026-12-14";

describe("parseStatementDate", () => {
  it("reads Indian statement dates day first", () => {
    expect(parseStatementDate("01/12/26")).toBe("2026-12-01");
    expect(parseStatementDate("05/11/2026")).toBe("2026-11-05");
    expect(parseStatementDate("5-11-2026 10:22:31")).toBe("2026-11-05");
    expect(parseStatementDate("01-Dec-2026")).toBe("2026-12-01");
    expect(parseStatementDate("1 Sept 2026")).toBe("2026-09-01");
    expect(parseStatementDate("2026-12-01")).toBe("2026-12-01");
  });

  it("reads Excel's own dates without time zones", () => {
    expect(parseStatementDate(46357)).toBe("2026-12-01");
  });

  it("rejects what isn't a real date", () => {
    expect(parseStatementDate("31/02/2026")).toBeNull();
    expect(parseStatementDate("13/13/2026")).toBeNull();
    expect(parseStatementDate("Opening Balance")).toBeNull();
    expect(parseStatementDate("********")).toBeNull();
    expect(parseStatementDate("")).toBeNull();
    expect(parseStatementDate(12)).toBeNull();
  });
});

describe("parseAmount", () => {
  it("reads Indian amounts", () => {
    expect(parseAmount("1,23,456.50")).toEqual({ value: 123456.5 });
    expect(parseAmount("₹500")).toEqual({ value: 500 });
    expect(parseAmount("INR 2,000")).toEqual({ value: 2000 });
    expect(parseAmount("(200.00)")).toEqual({ value: -200 });
    expect(parseAmount("-75")).toEqual({ value: -75 });
    expect(parseAmount(1180)).toEqual({ value: 1180 });
  });

  it("keeps a Dr or Cr mark", () => {
    expect(parseAmount("1,000.00 Cr")).toEqual({ value: 1000, side: "cr" });
    expect(parseAmount("1000.00Dr")).toEqual({ value: 1000, side: "dr" });
    expect(parseAmount("250 (Dr)")).toEqual({ value: 250, side: "dr" });
  });

  it("rejects text", () => {
    expect(parseAmount("")).toBeNull();
    expect(parseAmount("NEFT CR")).toBeNull();
  });
});

describe("findColumns", () => {
  it("finds HDFC's table, preferring the transaction date to the value date", () => {
    expect(
      findColumns([
        "Date",
        "Narration",
        "Chq./Ref.No.",
        "Value Dt",
        "Withdrawal Amt.",
        "Deposit Amt.",
        "Closing Balance",
      ]),
    ).toEqual({ date: 0, description: 1, reference: 2, out: 4, in: 5, balance: 6 });
  });

  it("finds ICICI's, SBI's and Axis's tables", () => {
    expect(
      findColumns([
        "S No.",
        "Value Date",
        "Transaction Date",
        "Cheque Number",
        "Transaction Remarks",
        "Withdrawal Amount (INR )",
        "Deposit Amount (INR )",
        "Balance (INR )",
      ]),
    ).toMatchObject({ date: 2, reference: 3, description: 4, out: 5, in: 6, balance: 7 });
    expect(
      findColumns([
        "Txn Date",
        "Value Date",
        "Description",
        "Ref No./Cheque No.",
        "Debit",
        "Credit",
        "Balance",
      ]),
    ).toMatchObject({ date: 0, description: 2, reference: 3, out: 4, in: 5, balance: 6 });
    expect(
      findColumns(["Tran Date", "CHQNO", "PARTICULARS", "DR", "CR", "BAL", "SOL"]),
    ).toMatchObject({
      date: 0,
      reference: 1,
      description: 2,
      out: 3,
      in: 4,
      balance: 5,
    });
  });

  it("finds a single amount column with a Dr/Cr column", () => {
    expect(findColumns(["Date", "Description", "Amount", "Dr/Cr", "Balance"])).toMatchObject({
      date: 0,
      description: 1,
      amount: 2,
      side: 3,
      balance: 4,
    });
  });

  it("ignores rows that aren't a transaction heading", () => {
    expect(findColumns(["Account No", ":", "50200012345678"])).toBeNull();
    expect(findColumns(["Date", "Narration"])).toBeNull();
  });
});

// An HDFC net-banking download, laid out as the bank lays it out.
const HDFC_ROWS: unknown[][] = [
  ["HDFC BANK Ltd."],
  ["M/S. ADVERTOUT STUDIO"],
  ["Account No :50200012345678", "", "", "", "Cust ID :12345678"],
  ["Statement From : 01/12/2026 To : 10/12/2026"],
  [],
  [
    "Date",
    "Narration",
    "Chq./Ref.No.",
    "Value Dt",
    "Withdrawal Amt.",
    "Deposit Amt.",
    "Closing Balance",
  ],
  ["********", "********", "********", "********", "********", "********", "********"],
  [
    "01/12/26",
    "NEFT CR-ICIC0000001-ACME LABS PVT LTD",
    "N335261234567",
    "01/12/26",
    "",
    "1,20,000.00",
    "2,20,000.00",
  ],
  [
    "02/12/26",
    "SALARY NOV RAVI KUMAR",
    "0000000000000000",
    "02/12/26",
    "25,000.00",
    "",
    "1,95,000.00",
  ],
  ["", "-IMPS TRANSFER", "", "", "", "", ""],
  ["03/12/26", "AWS INVOICE NOV", "", "03/12/26", "8,200.50", "", "1,86,799.50"],
  ["05/12/26", "OFFICE RENT DEC", "", "05/12/26", "60,000.00", "", "1,26,799.50"],
  [],
  ["STATEMENT SUMMARY :-"],
  ["Opening Balance", "Dr Count", "Cr Count", "Debits", "Credits", "Closing Bal"],
  ["1,00,000.00", "3", "1", "93,200.50", "1,20,000.00", "1,26,799.50"],
];

describe("parseStatementRows", () => {
  it("reads an HDFC statement: lines, directions, account number and balances", () => {
    const result = parseStatementRows(HDFC_ROWS, TODAY);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const s = result.statement;
    expect(s).toMatchObject({
      from: "2026-12-01",
      to: "2026-12-05",
      accountLast4: "5678",
      balanceCheck: "ok",
    });
    expect(s.lines).toEqual([
      {
        date: "2026-12-01",
        amount: 120000,
        direction: "in",
        description: "NEFT CR-ICIC0000001-ACME LABS PVT LTD",
        reference: "N335261234567",
        balance: 220000,
      },
      // The narration that ran onto the next row is joined; an all-zero reference is dropped.
      {
        date: "2026-12-02",
        amount: 25000,
        direction: "out",
        description: "SALARY NOV RAVI KUMAR -IMPS TRANSFER",
        balance: 195000,
      },
      {
        date: "2026-12-03",
        amount: 8200.5,
        direction: "out",
        description: "AWS INVOICE NOV",
        balance: 186799.5,
      },
      {
        date: "2026-12-05",
        amount: 60000,
        direction: "out",
        description: "OFFICE RENT DEC",
        balance: 126799.5,
      },
    ]);
  });

  it("reads an amount column with Dr/Cr marks", () => {
    const result = parseStatementRows(
      [
        ["Txn Date", "Description", "Amount", "Dr/Cr", "Balance"],
        ["01-Dec-2026", "UPI/ACME", "500.00", "CR", "1,500.00"],
        ["02-Dec-2026", "CARD SWIGGY", "200.00", "DR", "1,300.00"],
      ],
      TODAY,
    );
    expect(result.ok && result.statement.lines.map((l) => [l.direction, l.amount])).toEqual([
      ["in", 500],
      ["out", 200],
    ]);
  });

  it("refuses lines where it can't tell which way the money went", () => {
    const result = parseStatementRows(
      [
        ["Date", "Description", "Amount", "Balance"],
        ["01/12/2026", "SOMETHING", "500.00", "1,500.00"],
      ],
      TODAY,
    );
    expect(result).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/which way the money went/),
    });
  });

  it("refuses a statement whose running balance doesn't add up", () => {
    const rows = HDFC_ROWS.map((r) => [...r]);
    rows[10][4] = "8,000.50"; // misread AWS amount
    expect(parseStatementRows(rows, TODAY)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/running balance/),
    });
  });

  it("refuses dates after today, which usually means they were read the wrong way round", () => {
    expect(parseStatementRows(HDFC_ROWS, "2026-12-03")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/after today/),
    });
  });

  it("says so when there's no transaction table", () => {
    expect(parseStatementRows([["Hello"], ["World"]], TODAY)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/couldn't find the transaction table/),
    });
  });
});

describe("checkBalances", () => {
  const line = (direction: "in" | "out", amount: number, balance?: number): StatementLine => ({
    date: "2026-12-01",
    amount,
    direction,
    description: "",
    balance,
  });

  it("accepts statements printed newest first", () => {
    expect(checkBalances([line("out", 200, 1300), line("in", 500, 1500)])).toBe("ok");
  });

  it("accepts a card statement, where spending raises the balance", () => {
    expect(checkBalances([line("out", 200, 200), line("out", 300, 500), line("in", 500, 0)])).toBe(
      "ok",
    );
  });

  it("says none when the statement prints no balances", () => {
    expect(checkBalances([line("in", 500), line("out", 200)])).toBe("none");
  });

  it("catches a line that doesn't add up", () => {
    expect(checkBalances([line("in", 500, 1500), line("out", 200, 1400)])).toBe("mismatch");
  });
});

describe("parseStatementSheet", () => {
  const book = () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(HDFC_ROWS), "Statement");
    return wb;
  };

  it("reads an old-style .xls download", () => {
    const buffer = XLSX.write(book(), { type: "buffer", bookType: "biff8" }) as Buffer;
    const result = parseStatementSheet(buffer, TODAY);
    expect(result.ok && result.statement.lines).toHaveLength(4);
  });

  it("reads an .xlsx download, including Excel's own date cells", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ["Date", "Narration", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"],
        [46357, "NEFT CR ACME", "", 120000, 220000],
        [46358, "SALARY", 25000, "", 195000],
      ]),
      "Sheet1",
    );
    const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const result = parseStatementSheet(buffer, TODAY);
    expect(result.ok && result.statement).toMatchObject({
      from: "2026-12-01",
      to: "2026-12-02",
      balanceCheck: "ok",
    });
  });

  it("reads a CSV without turning day-first dates into US dates", () => {
    const csv = [
      "Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance",
      '01/12/26,"NEFT CR-ACME LABS, MUMBAI",N335,01/12/26,,"1,20,000.00","2,20,000.00"',
      "11/12/26,AWS,,11/12/26,8200.50,,211799.50",
    ].join("\n");
    const result = parseStatementSheet(Buffer.from(csv), TODAY);
    expect(result.ok && result.statement.lines.map((l) => [l.date, l.description])).toEqual([
      ["2026-12-01", "NEFT CR-ACME LABS, MUMBAI"],
      ["2026-12-11", "AWS"],
    ]);
  });

  it("says so when the file can't be read as a statement", () => {
    expect(parseStatementSheet(Buffer.from("just some text"), TODAY)).toMatchObject({ ok: false });
  });
});
