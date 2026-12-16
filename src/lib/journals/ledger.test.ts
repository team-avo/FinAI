import { beforeEach, describe, expect, it, vi } from "vitest";

/** Journals in Zoho Books, against a fake Zoho that records each call. */

const calls = vi.hoisted(
  () => [] as { path: string; method?: string; body?: unknown; query?: unknown }[],
);
const replies = vi.hoisted(() => ({ journalStatus: "draft", pages: [] as unknown[] }));

vi.mock("@/lib/zoho/client", () => ({
  zohoFetch: async (
    _conn: unknown,
    path: string,
    opts: { method?: string; body?: unknown; query?: { page?: number } } = {},
  ) => {
    calls.push({ path, method: opts.method, body: opts.body, query: opts.query });
    if (path === "/journals") {
      return { journal: { journal_id: "j1", entry_number: "12", status: replies.journalStatus } };
    }
    if (path === "/chartofaccounts" && opts.method === "POST") {
      return {
        chart_of_account: {
          account_id: "w1",
          account_name: "Rapido Wallet",
          account_type: "other_current_asset",
        },
      };
    }
    if (path === "/chartofaccounts/accounttransactions") {
      return replies.pages[(opts.query?.page ?? 1) - 1];
    }
    return {};
  },
  zohoFetchAll: async () => [
    { account_id: "b1", account_name: "HDFC Bank", account_type: "bank" },
    { account_id: "t1", account_name: "Travel Expense", account_type: "expense" },
    { account_id: "x1", account_name: "Old Account", account_type: "expense", is_active: false },
  ],
}));
vi.mock("@/lib/zoho/auth", () => ({
  findConnectionForUserOrg: vi.fn(),
  getFreshConnection: vi.fn(),
}));

import type { ZohoConnection } from "@/lib/db/schema";
import { zohoLedger } from "./ledger";

const ledger = zohoLedger({ id: "conn1" } as ZohoConnection);

beforeEach(() => {
  calls.length = 0;
  replies.journalStatus = "draft";
  replies.pages = [];
});

describe("journals in Zoho Books", () => {
  it("lists active accounts in their groups, marking the bank", async () => {
    expect(await ledger.listAccounts()).toEqual([
      { id: "b1", name: "HDFC Bank", code: null, group: "asset", isCashOrBank: true },
      { id: "t1", name: "Travel Expense", code: null, group: "expense", isCashOrBank: false },
    ]);
  });

  it("posts a manual journal and publishes it if Zoho kept it as a draft", async () => {
    const posted = await ledger.post({
      date: "2026-12-16",
      narration: "Rapido wallet top-up",
      lines: [
        { accountId: "w1", debit: 5000, credit: 0 },
        { accountId: "b1", debit: 0, credit: 5000, description: "From HDFC" },
      ],
    });

    expect(posted).toEqual({ id: "j1", number: "12" });
    expect(calls[0]).toMatchObject({
      path: "/journals",
      method: "POST",
      body: {
        journal_date: "2026-12-16",
        notes: "Rapido wallet top-up",
        line_items: [
          { account_id: "w1", debit_or_credit: "debit", amount: 5000 },
          { account_id: "b1", debit_or_credit: "credit", amount: 5000, description: "From HDFC" },
        ],
      },
    });
    expect(calls[1]).toEqual({
      path: "/journals/j1/status/publish",
      method: "POST",
      body: undefined,
      query: undefined,
    });
  });

  it("doesn't publish again when the journal is already published", async () => {
    replies.journalStatus = "published";
    await ledger.post({
      date: "2026-12-16",
      narration: "x",
      lines: [
        { accountId: "a", debit: 1, credit: 0 },
        { accountId: "b", debit: 0, credit: 1 },
      ],
    });
    expect(calls.map((c) => c.path)).toEqual(["/journals"]);
  });

  it("opens a wallet as an other current asset", async () => {
    const wallet = await ledger.createAccount("Rapido Wallet", "prepaid");
    expect(calls[0]).toMatchObject({
      method: "POST",
      body: { account_name: "Rapido Wallet", account_type: "other_current_asset" },
    });
    expect(wallet).toMatchObject({ id: "w1", group: "asset", isCashOrBank: false });
  });

  it("adds up the account's debits and credits across pages", async () => {
    replies.pages = [
      {
        transactions: [
          { debit_amount: 5000, credit_amount: 0 },
          { debit_amount: 0, credit_amount: "1000" },
        ],
        page_context: { has_more_page: true },
      },
      {
        transactions: [
          { debit_amount: 0, credit_amount: 250.5 },
          { debit_amount: 9999, credit_amount: 0, transaction_status: "draft" },
        ],
        page_context: { has_more_page: false },
      },
    ];
    const balance = await ledger.debitMinusCredit({
      id: "w1",
      name: "Rapido Wallet",
      group: "asset",
    });
    expect(balance).toBe(3749.5);
    expect(calls[0].query).toMatchObject({ account_id: "w1", page: 1 });
  });

  it("says so rather than showing ₹0 when Zoho returns no transaction list", async () => {
    replies.pages = [{}];
    await expect(ledger.debitMinusCredit({ id: "w1", name: "W", group: "asset" })).rejects.toThrow(
      "Zoho didn't return the account's transactions.",
    );
  });
});
