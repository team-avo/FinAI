import { describe, expect, it } from "vitest";
import type { approvalQueue } from "@/lib/db/schema";
import { balanceAccounts, postedJournalId, toPendingJournal } from "./portal";

type Row = typeof approvalQueue.$inferSelect;

const uberDraft = {
  ledger: "zoho",
  zohoConnectionId: "zc1",
  date: "2026-12-16",
  narration: "Uber rides paid from Uber wallet",
  lines: [
    {
      accountId: "a-travel",
      accountName: "Travel Expense",
      group: "expense",
      debit: 275,
      credit: 0,
    },
    {
      accountId: null,
      accountName: "Uber Wallet",
      group: "asset",
      newKind: "current_asset",
      debit: 0,
      credit: 275,
    },
  ],
  requestedBy: "919800002633",
};

const row = (over: Partial<Row>): Row =>
  ({
    id: "ap1",
    orgId: "o1",
    type: "journal_entry",
    status: "pending",
    payload: uberDraft,
    createdAt: new Date("2026-12-16T09:00:00Z"),
    ...over,
  }) as Row;

describe("postedJournalId", () => {
  it("reads the id an approval posted, and nothing else", () => {
    expect(postedJournalId({ posted: { id: "98001", number: "2" } })).toBe("98001");
    expect(postedJournalId({ posted: {} })).toBeNull();
    expect(postedJournalId(uberDraft)).toBeNull();
    expect(postedJournalId(null)).toBeNull();
  });
});

describe("toPendingJournal", () => {
  it("shows the entry, its total, and whether a YES on WhatsApp still posts it", () => {
    const created = new Date("2026-12-16T09:00:00Z").getTime();
    const p = toPendingJournal(row({}), created + 60_000);
    expect(p).toMatchObject({
      approvalId: "ap1",
      narration: "Uber rides paid from Uber wallet",
      postsTo: "Zoho Books",
      total: 275,
      answerableOnWhatsApp: true,
    });
    expect(p?.lines).toEqual([
      { account: "Travel Expense", debit: 275, credit: 0, newAccount: false },
      { account: "Uber Wallet", debit: 0, credit: 275, newAccount: true },
    ]);
    expect(toPendingJournal(row({}), created + 25 * 3600_000)?.answerableOnWhatsApp).toBe(false);
  });

  it("skips a payload that isn't a journal", () => {
    expect(toPendingJournal(row({ payload: { invoiceNumber: "INV-1" } }))).toBeNull();
  });
});

describe("balanceAccounts", () => {
  it("lists the wallets and loans FinAI's posted journals moved, once each", () => {
    const posted = { ...uberDraft, posted: { id: "98001" } };
    const accounts = balanceAccounts([
      { status: "pending", payload: { ...uberDraft, lines: [] } },
      { status: "approved", payload: posted },
      { status: "approved", payload: posted },
      { status: "approved", payload: uberDraft }, // approved but never posted
    ]);
    expect(accounts).toEqual([{ id: null, name: "Uber Wallet", group: "asset" }]);
  });

  it("leaves out bank and cash accounts and income or expense accounts", () => {
    const accounts = balanceAccounts([
      {
        status: "approved",
        payload: {
          ...uberDraft,
          posted: { id: "98002" },
          lines: [
            {
              accountId: "hdfc",
              accountName: "HDFC Current",
              group: "asset",
              isCashOrBank: true,
              debit: 0,
              credit: 500,
            },
            {
              accountId: "loan",
              accountName: "Loan from Director",
              group: "liability",
              debit: 500,
              credit: 0,
            },
            { accountId: "sales", accountName: "Sales", group: "income", debit: 0, credit: 0 },
          ],
        },
      },
    ]);
    expect(accounts).toEqual([{ id: "loan", name: "Loan from Director", group: "liability" }]);
  });
});
