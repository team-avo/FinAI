import { beforeEach, describe, expect, it, vi } from "vitest";
import { computeBankPnL } from "@/lib/bank/pnl";

vi.mock("@/lib/books", () => ({
  zohoBooks: async () => ({ id: "c1" }),
  notInZohoBooks: async () => "",
}));
vi.mock("@/lib/trpc/routers/activity", () => ({ logActivity: async () => {} }));
vi.mock("@/lib/bank/sync", () => ({
  ensureBankData: async () => ({
    balances: [
      { accountId: "b1", name: "HDFC Current", balance: 0 },
      { accountId: "c1", name: "HDFC Diners Card", balance: 0 },
    ],
    lastSyncedAt: null,
  }),
  getBankSyncState: async () => null,
}));
const getBankPnL = vi.hoisted(() => vi.fn());
vi.mock("@/lib/bank/pnl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bank/pnl")>()),
  getBankPnL,
  latestBankTransactionDate: async () => null,
}));

import { buildGetBankPnL } from "./bank-pnl";

const spent = computeBankPnL([
  {
    amount: "1200",
    direction: "out",
    zohoStatus: "categorized",
    transactionType: "expense",
    category: "Travel Expense",
    payee: null,
  },
]);

function ask(sendChart: ReturnType<typeof vi.fn> | undefined, input: Record<string, unknown>) {
  const tool = buildGetBankPnL({ orgId: "o1", actor: "ai_whatsapp", sendChart });
  // biome-ignore lint/suspicious/noExplicitAny: calling the tool's execute directly
  return (tool.execute as any)(input, { toolCallId: "t1", messages: [] }) as Promise<string>;
}

describe("getBankPnL on WhatsApp", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getBankPnL.mockResolvedValue(spent);
  });

  it("sends the P&L as a picture, for the account asked for, and tells Claude it did", async () => {
    const sendChart = vi.fn().mockResolvedValue(undefined);
    const text = await ask(sendChart, { period: "this_month", account: "Diners" });
    expect(getBankPnL).toHaveBeenCalledWith("o1", expect.anything(), "c1");
    expect(sendChart).toHaveBeenCalledWith(
      expect.objectContaining({ pnl: spent, accountName: "HDFC Diners Card" }),
    );
    expect(text).toContain("A picture of this P&L");
    expect(text).toContain("Travel Expense: ₹1,200");
  });

  it("still answers with every figure when the picture can't be sent", async () => {
    const sendChart = vi.fn().mockRejectedValue(new Error("WhatsApp media upload failed"));
    const text = await ask(sendChart, { period: "this_month" });
    expect(text).toContain("Travel Expense: ₹1,200");
    expect(text).not.toContain("A picture of this P&L");
  });

  it("sends no picture when asked not to, when there's nothing to show, or off WhatsApp", async () => {
    const sendChart = vi.fn().mockResolvedValue(undefined);
    await ask(sendChart, { period: "this_month", chart: false });
    getBankPnL.mockResolvedValue(computeBankPnL([]));
    await ask(sendChart, { period: "this_month" });
    expect(sendChart).not.toHaveBeenCalled();
    getBankPnL.mockResolvedValue(spent);
    expect(await ask(undefined, { period: "this_month" })).not.toContain("A picture");
  });

  it("names the accounts when the one asked for doesn't exist", async () => {
    const text = await ask(vi.fn(), { period: "this_month", account: "Axis" });
    expect(text).toBe(
      'No account matches "Axis". The accounts are: HDFC Current; HDFC Diners Card.',
    );
  });
});
