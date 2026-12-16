import { describe, expect, it, vi } from "vitest";
import type { ZohoConnection } from "@/lib/db/schema";

const zohoFetchAll = vi.hoisted(() => vi.fn());
vi.mock("./client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./client")>()),
  zohoFetchAll,
}));

import {
  listZohoBankTransactions,
  toBankBalance,
  toBankTransactionRow,
  type ZohoBankTransaction,
} from "./bank";

const account = { account_id: "acc1", account_name: "HDFC Current" };
const line = (t: Partial<ZohoBankTransaction>): ZohoBankTransaction => ({
  transaction_id: "tx1",
  date: "2026-12-10",
  amount: 1500,
  account_id: "acc1",
  ...t,
});

describe("toBankTransactionRow", () => {
  it("reads which way the money went from debit or credit", () => {
    expect(
      toBankTransactionRow("org", account, line({ debit_or_credit: "debit" }))?.direction,
    ).toBe("in");
    expect(
      toBankTransactionRow("org", account, line({ debit_or_credit: "credit" }))?.direction,
    ).toBe("out");
  });

  it("falls back to the transaction type when Zoho leaves debit or credit out", () => {
    expect(
      toBankTransactionRow("org", account, line({ transaction_type: "expense" }))?.direction,
    ).toBe("out");
    expect(
      toBankTransactionRow("org", account, line({ transaction_type: "deposit" }))?.direction,
    ).toBe("in");
  });

  it("copies what the P&L needs", () => {
    expect(
      toBankTransactionRow(
        "org",
        account,
        line({
          amount: -8200.5,
          debit_or_credit: "credit",
          transaction_type: "Expense",
          status: "Categorized",
          offset_account_name: "Software",
          vendor_name: "AWS",
          description: "AWS invoice",
          reference_number: "UTR123",
        }),
      ),
    ).toEqual({
      orgId: "org",
      zohoTransactionId: "tx1",
      zohoAccountId: "acc1",
      accountName: "HDFC Current",
      date: "2026-12-10",
      amount: "8200.50",
      direction: "out",
      zohoStatus: "categorized",
      transactionType: "expense",
      category: "Software",
      payee: "AWS",
      description: "AWS invoice",
      referenceNumber: "UTR123",
    });
  });

  it("treats a line with no status as uncategorised", () => {
    expect(toBankTransactionRow("org", account, line({}))?.zohoStatus).toBe("uncategorized");
  });

  it("skips lines without a usable date or amount", () => {
    expect(toBankTransactionRow("org", account, line({ date: "10/12/2026" }))).toBeNull();
    expect(
      toBankTransactionRow("org", account, line({ amount: Number.NaN as unknown as number })),
    ).toBeNull();
  });
});

describe("toBankBalance", () => {
  const base = {
    account_id: "acc1",
    account_name: "SBI Current",
    account_type: "bank",
    balance: -100,
  };

  it("keeps the bank's own balance and feed health when there's a feed", () => {
    expect(
      toBankBalance({
        ...base,
        bank_balance: 50000,
        uncategorized_transactions: 4,
        feeds_last_refresh_date: "2026-12-10",
        feeds_last_refresh_time: "09:12 AM",
        feed_status: "active",
        mfa_required: true,
        consent_info: { consent_remaining_days: "5", is_consent_expired: "false" },
      }),
    ).toEqual({
      accountId: "acc1",
      name: "SBI Current",
      balance: -100,
      bankBalance: 50000,
      uncategorized: 4,
      feedLastRefreshed: "2026-12-10 09:12 AM",
      feedStatus: "active",
      needsOtp: true,
      consentDaysLeft: 5,
      consentExpired: false,
    });
  });

  it("has no bank balance or consent days for an account without a feed", () => {
    // As Zoho returned it for an account filled by an uploaded statement.
    expect(
      toBankBalance({
        ...base,
        bank_balance: 0,
        feeds_last_refresh_date: "",
        feeds_last_refresh_time: "",
        feed_status: "",
        mfa_required: false,
        consent_info: { consent_remaining_days: "", is_consent_expired: "" },
      }),
    ).toMatchObject({
      bankBalance: null,
      needsOtp: false,
      consentDaysLeft: null,
      consentExpired: false,
    });
  });
});

describe("listZohoBankTransactions", () => {
  it("returns each line once, and only the dates asked for", async () => {
    zohoFetchAll.mockImplementation(async (_c, _p, _k, opts: { query: Record<string, string> }) =>
      opts.query.filter_by === "Status.All"
        ? [
            line({ transaction_id: "a", date: "2026-11-05", status: "categorized" }),
            line({ transaction_id: "b", date: "2026-11-20" }),
            // Outside the dates: Zoho's "all" view doesn't always keep to them.
            line({ transaction_id: "c", date: "2026-12-03", status: "categorized" }),
          ]
        : [line({ transaction_id: "b", date: "2026-11-20" })],
    );
    const lines = await listZohoBankTransactions({} as ZohoConnection, "acc1", {
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(lines.map((l) => l.transaction_id)).toEqual(["a", "b"]);
  });
});
