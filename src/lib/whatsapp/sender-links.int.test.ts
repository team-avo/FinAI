import { eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import {
  organizations,
  users,
  whatsappInboundMessages,
  whatsappJoinCodes,
  whatsappLinks,
} from "@/lib/db/schema";
import {
  createJoinCode,
  hasWrittenInLastDay,
  linkNumbersToOrg,
  redeemJoinCode,
  resolveSender,
} from "./sender-links";

/**
 * Linking WhatsApp numbers to companies, against a real Postgres (the
 * single-use claim and the unique number are what's under test). Skipped
 * without DATABASE_URL.
 *
 * Numbers are from +44 7700 900000–099 (a range reserved for fiction); the
 * other WhatsApp integration tests use 100–199 and 200–299, so files running
 * in parallel never clean up each other's numbers.
 */

const PREFIX = "test_walinks_";
const ORG_A = `${PREFIX}org_a`;
const ORG_B = `${PREFIX}org_b`;
const OWNER = `${PREFIX}owner`;
const num = (n: number) => `447700900${String(n).padStart(3, "0")}`;
const HOUR = 60 * 60 * 1000;

async function cleanup() {
  await db.delete(whatsappLinks).where(like(whatsappLinks.phone, "+4477009000%"));
  await db.delete(organizations).where(inArray(organizations.id, [ORG_A, ORG_B])); // cascades codes
  await db.delete(users).where(eq(users.id, OWNER));
  await db
    .delete(whatsappInboundMessages)
    .where(like(whatsappInboundMessages.id, `wamid.${PREFIX}%`));
}

const codeRow = async (code: string) =>
  (await db.select().from(whatsappJoinCodes).where(eq(whatsappJoinCodes.code, code)))[0];

describe.skipIf(!process.env.DATABASE_URL)("WhatsApp number links", () => {
  beforeAll(async () => {
    await cleanup();
    await db.insert(organizations).values([
      { id: ORG_A, name: "Acme Traders" },
      { id: ORG_B, name: "Beta Foods" },
    ]);
    await db.insert(users).values({ id: OWNER, name: "Asha", email: `${OWNER}@t.test` });
  });
  beforeEach(async () => {
    await db.delete(whatsappLinks).where(like(whatsappLinks.phone, "+4477009000%"));
  });
  afterAll(cleanup);

  it("links the sender to the code's org and access, and spends the code", async () => {
    const { code } = await createJoinCode({
      orgId: ORG_A,
      createdBy: OWNER,
      userId: OWNER,
      canInvoice: true,
    });

    expect(await redeemJoinCode(num(1), code)).toEqual({
      ok: true,
      orgId: ORG_A,
      orgName: "Acme Traders",
      name: "Asha",
      plan: null,
      canInvoice: true,
      relinked: false,
    });
    expect(await resolveSender(num(1))).toEqual({
      phone: `+${num(1)}`,
      orgId: ORG_A,
      orgName: "Acme Traders",
      userId: OWNER,
      canInvoice: true,
    });
    const [link] = await db
      .select()
      .from(whatsappLinks)
      .where(eq(whatsappLinks.phone, `+${num(1)}`));
    expect(link).toMatchObject({ linkedBy: OWNER });
    expect(await codeRow(code)).toMatchObject({ usedByPhone: `+${num(1)}` });
    expect((await codeRow(code)).usedAt).toBeInstanceOf(Date);
  });

  it("refuses a code that was already used, and doesn't link the second number", async () => {
    const { code } = await createJoinCode({ orgId: ORG_A, createdBy: OWNER, canInvoice: false });
    expect(await redeemJoinCode(num(2), code)).toMatchObject({ ok: true });

    expect(await redeemJoinCode(num(3), code)).toEqual({ ok: false, reason: "used" });
    expect(await resolveSender(num(3))).toBeNull();
  });

  it("refuses an expired code and leaves it unused", async () => {
    const { code } = await createJoinCode({
      orgId: ORG_A,
      createdBy: OWNER,
      canInvoice: true,
      now: new Date(Date.now() - 25 * HOUR),
    });
    expect(await redeemJoinCode(num(4), code)).toEqual({ ok: false, reason: "expired" });
    expect(await resolveSender(num(4))).toBeNull();
    expect((await codeRow(code)).usedAt).toBeNull();
  });

  it("still takes a code just inside its day", async () => {
    const { code } = await createJoinCode({
      orgId: ORG_A,
      createdBy: OWNER,
      canInvoice: false,
      now: new Date(Date.now() - 23 * HOUR),
    });
    expect(await redeemJoinCode(num(5), code)).toMatchObject({ ok: true });
  });

  it("refuses a code that doesn't exist", async () => {
    expect(await redeemJoinCode(num(6), "ZZZZZZZZ")).toEqual({ ok: false, reason: "invalid" });
    expect(await resolveSender(num(6))).toBeNull();
  });

  it("routes each number to its own company, and an unknown one nowhere", async () => {
    const a = await createJoinCode({ orgId: ORG_A, createdBy: OWNER, canInvoice: true });
    const b = await createJoinCode({ orgId: ORG_B, createdBy: null, canInvoice: false });
    await redeemJoinCode(num(7), a.code);
    await redeemJoinCode(`+44 7700 900${"008"}`, b.code); // formatting doesn't matter

    expect(await resolveSender(num(7))).toMatchObject({ orgId: ORG_A, canInvoice: true });
    expect(await resolveSender(num(8))).toMatchObject({ orgId: ORG_B, canInvoice: false });
    expect(await resolveSender(num(9))).toBeNull();
    expect(await resolveSender("not a number")).toBeNull();
  });

  it("won't move a number to another company, and the code stays usable", async () => {
    const a = await createJoinCode({ orgId: ORG_A, createdBy: OWNER, canInvoice: true });
    await redeemJoinCode(num(10), a.code);
    const b = await createJoinCode({ orgId: ORG_B, createdBy: null, canInvoice: true });

    expect(await redeemJoinCode(num(10), b.code)).toEqual({
      ok: false,
      reason: "linked_elsewhere",
      orgName: "Acme Traders",
    });
    expect(await resolveSender(num(10))).toMatchObject({ orgId: ORG_A });
    expect((await codeRow(b.code)).usedAt).toBeNull();
    expect(await redeemJoinCode(num(11), b.code)).toMatchObject({ ok: true, orgId: ORG_B });
  });

  it("gives a number already in the company the new code's access", async () => {
    const first = await createJoinCode({
      orgId: ORG_A,
      createdBy: OWNER,
      userId: OWNER,
      canInvoice: false,
    });
    await redeemJoinCode(num(12), first.code);
    const second = await createJoinCode({ orgId: ORG_A, createdBy: OWNER, canInvoice: true });

    expect(await redeemJoinCode(num(12), second.code)).toMatchObject({
      ok: true,
      canInvoice: true,
      relinked: true,
    });
    // The new code named no member, so the link keeps the one it had.
    expect(await resolveSender(num(12))).toMatchObject({ canInvoice: true, userId: OWNER });
  });

  it("lets one of two phones sending the same code at once win", async () => {
    const { code } = await createJoinCode({ orgId: ORG_A, createdBy: OWNER, canInvoice: true });
    const results = await Promise.all([
      redeemJoinCode(num(13), code),
      redeemJoinCode(num(14), code),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const linked = await Promise.all([resolveSender(num(13)), resolveSender(num(14))]);
    expect(linked.filter(Boolean)).toHaveLength(1);
  });

  it("knows whether an unknown number already wrote in the last day", async () => {
    const from = num(15);
    const now = new Date();
    await db.insert(whatsappInboundMessages).values([
      {
        id: `wamid.${PREFIX}old`,
        fromNumber: from,
        receivedAt: new Date(now.getTime() - 25 * HOUR),
      },
      { id: `wamid.${PREFIX}first`, fromNumber: from, receivedAt: now },
    ]);
    expect(await hasWrittenInLastDay(from, `wamid.${PREFIX}first`, now)).toBe(false);

    await db
      .insert(whatsappInboundMessages)
      .values({ id: `wamid.${PREFIX}second`, fromNumber: from, receivedAt: now });
    expect(await hasWrittenInLastDay(from, `wamid.${PREFIX}second`, now)).toBe(true);
  });

  it("moves the old allow-list into links, and can run again", async () => {
    const b = await createJoinCode({ orgId: ORG_B, createdBy: null, canInvoice: false });
    await redeemJoinCode(num(18), b.code);
    const numbers = [`+44 7700 900016`, num(17), "12345", num(18)];

    const first = await linkNumbersToOrg({
      orgId: ORG_A,
      numbers,
      canInvoice: true,
      linkedBy: "script:test",
    });
    expect(first).toEqual({
      linked: [`+${num(16)}`, `+${num(17)}`],
      updated: [],
      skipped: [
        { input: "12345", reason: "invalid" },
        { input: num(18), reason: "linked_elsewhere" },
      ],
    });
    expect(await resolveSender(num(16))).toMatchObject({ orgId: ORG_A, canInvoice: true });
    expect(await resolveSender(num(18))).toMatchObject({ orgId: ORG_B, canInvoice: false });

    const again = await linkNumbersToOrg({
      orgId: ORG_A,
      numbers,
      canInvoice: true,
      linkedBy: "script:test",
    });
    expect(again.linked).toEqual([]);
    expect(again.updated).toEqual([`+${num(16)}`, `+${num(17)}`]);
  });
});
