import { describe, expect, it } from "vitest";
import { DEFAULT_COA } from "@/lib/db/seed/coa";
import {
  buildLedgersXml,
  buildVouchersXml,
  gstDutyHeadFor,
  tallyGroupFor,
  tallyLedgerName,
  voucherTypeFor,
  xmlText,
} from "./tally";
import { wellFormed } from "./well-formed";

const group = (code: string) => {
  const a = DEFAULT_COA.find((x) => x.code === code);
  if (!a) throw new Error(`no seed account ${code}`);
  return tallyGroupFor(a);
};

describe("tallyGroupFor", () => {
  it("puts FinAI's default accounts under Tally's own groups", () => {
    expect(group("1110")).toBe("Cash-in-Hand");
    expect(group("1130")).toBe("Cash-in-Hand");
    expect(group("1120")).toBe("Bank Accounts");
    expect(group("1200")).toBe("Sundry Debtors");
    expect(group("1400")).toBe("Loans & Advances (Asset)");
    expect(group("1510")).toBe("Duties & Taxes");
    expect(group("1600")).toBe("Current Assets");
    expect(group("1910")).toBe("Fixed Assets");
    expect(group("2100")).toBe("Sundry Creditors");
    expect(group("2230")).toBe("Duties & Taxes");
    expect(group("2300")).toBe("Duties & Taxes");
    expect(group("2400")).toBe("Current Liabilities");
    expect(group("2910")).toBe("Loans (Liability)");
    expect(group("3100")).toBe("Capital Account");
    expect(group("3200")).toBe("Reserves & Surplus");
    expect(group("4120")).toBe("Sales Accounts");
    expect(group("4910")).toBe("Indirect Incomes");
    expect(group("5100")).toBe("Direct Expenses");
    expect(group("6540")).toBe("Indirect Expenses");
  });

  it("places an account the user added by its code, else by its type", () => {
    expect(tallyGroupFor({ code: "1610", name: "Swiggy Wallet", type: "asset" })).toBe("Current Assets");
    expect(tallyGroupFor({ code: "1140", name: "ICICI Current", type: "asset" })).toBe("Bank Accounts");
    expect(tallyGroupFor({ code: "X-1", name: "Odd", type: "expense" })).toBe("Indirect Expenses");
    expect(tallyGroupFor({ code: "X-2", name: "Odd", type: "income" })).toBe("Indirect Incomes");
  });
});

describe("ledger names", () => {
  it("keeps FinAI's names, but not one Tally already uses for a group or ledger", () => {
    expect(tallyLedgerName("Meals & Food")).toBe("Meals & Food");
    expect(tallyLedgerName("Capital Account")).toBe("Capital Account - FinAI");
    expect(tallyLedgerName(" cash ")).toBe("cash - FinAI");
  });

  it("knows the GST duty head from the name", () => {
    expect(gstDutyHeadFor("CGST Payable")).toBe("Central Tax");
    expect(gstDutyHeadFor("SGST Input Credit")).toBe("State Tax");
    expect(gstDutyHeadFor("IGST Payable")).toBe("Integrated Tax");
    expect(gstDutyHeadFor("TDS Payable")).toBeUndefined();
  });
});

describe("voucherTypeFor", () => {
  const l = (group: string, debit: number, credit: number) => ({ group, debit, credit });
  it("makes invoices Sales and bills Purchase", () => {
    expect(voucherTypeFor("invoice", [l("Sundry Debtors", 118, 0), l("Sales Accounts", 0, 118)])).toBe("Sales");
    expect(voucherTypeFor("bill", [l("Indirect Expenses", 100, 0), l("Sundry Creditors", 0, 100)])).toBe("Purchase");
  });

  it("reads the rest from cash and bank", () => {
    expect(voucherTypeFor("expense", [l("Indirect Expenses", 450, 0), l("Cash-in-Hand", 0, 450)])).toBe("Payment");
    expect(voucherTypeFor("payment", [l("Bank Accounts", 500, 0), l("Sundry Debtors", 0, 500)])).toBe("Receipt");
    expect(voucherTypeFor("manual", [l("Cash-in-Hand", 1000, 0), l("Bank Accounts", 0, 1000)])).toBe("Contra");
    expect(voucherTypeFor("manual", [l("Current Assets", 175, 0), l("Indirect Expenses", 0, 175)])).toBe("Journal");
  });
});

describe("the XML", () => {
  it("escapes text and writes anything beyond ASCII as a character reference", () => {
    expect(xmlText(`A & B <"Ltd">`)).toBe("A &amp; B &lt;&quot;Ltd&quot;&gt;");
    expect(xmlText("Salary — Full Time ₹")).toBe("Salary &#8212; Full Time &#8377;");
  });

  it("writes ledgers under their group, with GST details", () => {
    const xml = buildLedgersXml([
      { name: "Meals & Food", parent: "Indirect Expenses" },
      { name: "CGST Payable", parent: "Duties & Taxes", gstDutyHead: "Central Tax" },
      { name: "Acme Ltd", parent: "Sundry Debtors", gstin: "27AAPFU0939F1ZV", state: "Maharashtra" },
    ]);
    expect(wellFormed(xml)).toBe(true);
    expect(xml).toContain("<REPORTNAME>All Masters</REPORTNAME>");
    expect(xml).toContain('<LEDGER NAME="Meals &amp; Food" ACTION="Create">');
    expect(xml).toContain("<PARENT>Indirect Expenses</PARENT>");
    expect(xml).toContain("<GSTDUTYHEAD>Central Tax</GSTDUTYHEAD>");
    expect(xml).toContain("<PARTYGSTIN>27AAPFU0939F1ZV</PARTYGSTIN>");
    expect(xml).toContain("<LEDSTATENAME>Maharashtra</LEDSTATENAME>");
  });

  it("writes a debit as a negative amount and a credit as a positive one", () => {
    const xml = buildVouchersXml([
      {
        id: "e1",
        date: "2026-12-23",
        type: "Sales",
        number: "INV-0007",
        party: "Acme Ltd",
        narration: "Invoice to Acme Ltd",
        lines: [
          { ledger: "Acme Ltd", debit: 1180, credit: 0, isParty: true },
          { ledger: "Service Revenue", debit: 0, credit: 1000 },
          { ledger: "IGST Payable", debit: 0, credit: 180 },
        ],
      },
    ]);
    expect(wellFormed(xml)).toBe(true);
    expect(xml).toContain('<VOUCHER REMOTEID="finai-e1" VCHTYPE="Sales" ACTION="Create" OBJVIEW="Accounting Voucher View">');
    expect(xml).toContain("<DATE>20261223</DATE>");
    expect(xml).toContain("<VOUCHERNUMBER>INV-0007</VOUCHERNUMBER>");
    expect(xml).toContain("<PARTYLEDGERNAME>Acme Ltd</PARTYLEDGERNAME>");
    expect(xml).toMatch(
      /<LEDGERNAME>Acme Ltd<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE>\s*<ISPARTYLEDGER>Yes<\/ISPARTYLEDGER>\s*<AMOUNT>-1180.00<\/AMOUNT>/,
    );
    expect(xml).toMatch(
      /<LEDGERNAME>Service Revenue<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>1000.00<\/AMOUNT>/,
    );
  });
});
