import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Journal entries end to end in FinAI's own ledger (no Zoho connected), against
 * a real Postgres: the Rapido wallet from top-up to what's left, YES/NO, and the
 * checks on the way. Skipped without DATABASE_URL.
 */

vi.mock("@/lib/zoho/auth", () => ({
  findConnectionForUserOrg: async () => null,
  getFreshConnection: async () => {
    throw new Error("Zoho isn't used in this test.");
  },
}));
vi.mock("@/lib/trpc/routers/activity", () => ({ logActivity: async () => {} }));

import { buildJournalTools } from "@/lib/ai/tools/journal";
import { db } from "@/lib/db/client";
import { approvalQueue, chartOfAccounts, journalEntries, organizations } from "@/lib/db/schema";
import { ensureOrgSeeded } from "@/lib/db/seed";
import { resolvePendingJournalByText } from "./drafts";

const orgId = "test_journal_org";
const PHONE = "919800000001";
const tools = buildJournalTools({ orgId, whatsappTo: PHONE });

// biome-ignore lint/suspicious/noExplicitAny: calling the tools' execute directly
const run = (name: keyof typeof tools, input: Record<string, unknown>): Promise<any> =>
  // biome-ignore lint/suspicious/noExplicitAny: as above
  (tools[name].execute as any)(input, { toolCallId: "t", messages: [] });

const answer = (text: "approve" | "reject", from = "+91 98000 00001") =>
  resolvePendingJournalByText({ orgId, from, action: text });

const topUpAndRides = {
  date: "2026-12-16",
  narration: "Rapido wallet top-up and rides",
  lines: [
    { account: "Rapido Wallet", debit: 5000 },
    { account: "Bank Account", credit: 5000 },
    { account: "Local Transport (Cab/Auto)", debit: 1000 },
    { account: "Rapido Wallet", credit: 1000 },
  ],
  newAccounts: [{ name: "Rapido Wallet", kind: "prepaid" }],
};

const entriesPosted = async () =>
  (await db.select().from(journalEntries).where(eq(journalEntries.orgId, orgId))).length;

describe.skipIf(!process.env.DATABASE_URL)("journal entries in FinAI's own books", () => {
  const cleanup = async () => {
    // Journal lines hold on to their accounts, so the entries go first.
    await db.delete(journalEntries).where(eq(journalEntries.orgId, orgId));
    await db.delete(organizations).where(eq(organizations.id, orgId)); // cascades the rest
  };
  beforeAll(async () => {
    await cleanup();
    await ensureOrgSeeded(orgId);
  });
  afterAll(cleanup);
  beforeEach(async () => {
    // Nothing left waiting from the test before.
    await db.delete(approvalQueue).where(eq(approvalQueue.orgId, orgId));
  });

  it("tops up a Rapido wallet, uses part of it, and knows ₹4,000 is left", async () => {
    const drafted = await run("draftJournalEntry", topUpAndRides);
    expect(drafted).toMatchObject({
      status: "drafted",
      postsTo: "FinAI's books",
      entry: [
        "Dr Rapido Wallet (new account) ₹5,000.00",
        "Cr Bank Account ₹5,000.00",
        "Dr Local Transport (Cab/Auto) ₹1,000.00",
        "Cr Rapido Wallet (new account) ₹1,000.00",
      ],
      total: "₹6,000.00",
      balances: [{ account: "Rapido Wallet", before: "₹0.00", after: "₹4,000.00" }],
      newAccounts: ["Rapido Wallet"],
      warnings: [],
    });

    // Held, not posted: no entry and no new account until the user says YES.
    expect(await entriesPosted()).toBe(0);
    const wallet = () =>
      db
        .select()
        .from(chartOfAccounts)
        .where(and(eq(chartOfAccounts.orgId, orgId), eq(chartOfAccounts.name, "Rapido Wallet")));
    expect(await wallet()).toEqual([]);

    const reply = await answer("approve");
    expect(reply).toBe(
      "✅ Posted the journal to FinAI's books: Rapido wallet top-up and rides.\nRapido Wallet now has ₹4,000.00.",
    );
    expect(await entriesPosted()).toBe(1);
    expect(await wallet()).toMatchObject([{ code: "1601", type: "asset" }]);

    // A second YES finds nothing waiting, so it goes to the assistant as normal.
    expect(await answer("approve")).toBeNull();

    expect(await run("getAccountBalance", { account: "rapido wallet" })).toMatchObject({
      found: true,
      account: "Rapido Wallet",
      balance: "₹4,000.00",
    });
  });

  it("shows what's left after later rides, and NO posts nothing", async () => {
    const drafted = await run("draftJournalEntry", {
      narration: "Rapido rides",
      lines: [
        { account: "Local Transport (Cab/Auto)", debit: 300 },
        { account: "Rapido Wallet", credit: 300 },
      ],
    });
    expect(drafted.balances).toEqual([
      { account: "Rapido Wallet", before: "₹4,000.00", after: "₹3,700.00" },
    ]);

    expect(await answer("reject")).toBe("❌ Cancelled. The journal entry wasn't posted.");
    expect(await entriesPosted()).toBe(1);
    expect((await run("getAccountBalance", { account: "Rapido Wallet" })).balance).toBe(
      "₹4,000.00",
    );
  });

  it("warns when more is used than is in the wallet", async () => {
    const drafted = await run("draftJournalEntry", {
      narration: "Rapido rides",
      lines: [
        { account: "Local Transport (Cab/Auto)", debit: 4500 },
        { account: "Rapido Wallet", credit: 4500 },
      ],
    });
    expect(drafted.balances).toEqual([
      { account: "Rapido Wallet", before: "₹4,000.00", after: "−₹500.00" },
    ]);
    expect(drafted.warnings).toEqual([
      "Rapido Wallet would go below zero (−₹500.00): more would come out of it than is in it. An amount may be off, or an earlier entry missing. Check with the user.",
    ]);
  });

  it("keeps one entry waiting per person, so YES posts the latest", async () => {
    await run("draftJournalEntry", {
      narration: "First try",
      lines: [
        { account: "Capital Account", credit: 100000 },
        { account: "Bank Account", debit: 100000 },
      ],
    });
    await run("draftJournalEntry", {
      narration: "Owner put in capital",
      lines: [
        { account: "Capital Account", credit: 200000 },
        { account: "Bank Account", debit: 200000 },
      ],
    });
    const pending = await db
      .select()
      .from(approvalQueue)
      .where(and(eq(approvalQueue.orgId, orgId), eq(approvalQueue.status, "pending")));
    expect(pending).toHaveLength(1);

    expect(await answer("approve")).toBe(
      "✅ Posted the journal to FinAI's books: Owner put in capital.\nCapital Account now has ₹2,00,000.00.",
    );
  });

  it("shows the owner's drawings as a debit balance, without a warning", async () => {
    const drafted = await run("draftJournalEntry", {
      narration: "Owner's drawings",
      lines: [
        { account: "Owner's Drawings", debit: 20000 },
        { account: "Bank Account", credit: 20000 },
      ],
      newAccounts: [{ name: "Owner's Drawings", kind: "equity" }],
    });
    expect(drafted).toMatchObject({
      balances: [{ account: "Owner's Drawings", before: "₹0.00", after: "₹20,000.00 Dr" }],
      warnings: [],
    });
    expect(await answer("approve")).toBe(
      "✅ Posted the journal to FinAI's books: Owner's drawings.\nOwner's Drawings now has ₹20,000.00 Dr.",
    );
  });

  it("leaves YES to a forwarded invoice put to the same number after the entry", async () => {
    await run("draftJournalEntry", {
      narration: "Owner put in more capital",
      lines: [
        { account: "Capital Account", credit: 50000 },
        { account: "Bank Account", debit: 50000 },
      ],
    });
    const later = new Date(Date.now() + 1000);
    const bill = (to: string) => ({
      orgId,
      type: "bill_record" as const,
      sourceChannel: "email" as const,
      payload: { notifiedNumbers: [to] },
      createdAt: later,
    });
    const [ours] = await db
      .insert(approvalQueue)
      .values([bill("+919800000001"), bill("+919800000002")])
      .returning();
    expect(await answer("approve")).toBeNull();

    // Someone else's bill doesn't get in the way.
    await db.delete(approvalQueue).where(eq(approvalQueue.id, ours.id));
    expect(await answer("approve")).toMatch(/^✅ Posted the journal/);
  });

  it("only answers to the number that asked", async () => {
    await run("draftJournalEntry", topUpAndRides);
    expect(
      await resolvePendingJournalByText({ orgId, from: "919800000002", action: "approve" }),
    ).toBeNull();
  });

  it("sends back what to fix instead of guessing", async () => {
    expect(
      await run("draftJournalEntry", {
        narration: "Bad",
        lines: [
          { account: "Bank Account", debit: 100 },
          { account: "Capital Account", credit: 90 },
        ],
      }),
    ).toEqual({
      status: "needs_fix",
      problems: ["Debits (₹100.00) and credits (₹90.00) don't match."],
    });

    const unknown = await run("draftJournalEntry", {
      narration: "Wallet",
      lines: [
        { account: "Wallet Rapido", debit: 100 },
        { account: "Bank Account", credit: 100 },
      ],
    });
    expect(unknown).toMatchObject({
      status: "unknown_accounts",
      accounts: [{ asked: "Wallet Rapido", options: ["Rapido Wallet"] }],
    });
  });
});
