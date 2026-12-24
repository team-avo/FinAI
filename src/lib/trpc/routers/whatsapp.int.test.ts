import { eq, inArray, like } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import {
  memberships,
  organizations,
  users,
  whatsappJoinCodes,
  whatsappLinks,
} from "@/lib/db/schema";
import type { MemberRole } from "../context";
import { createCallerFactory } from "../init";
import { whatsappRouter } from "./whatsapp";

/**
 * Settings → Connect WhatsApp: who may make join codes and remove numbers.
 * Against a real Postgres; skipped without DATABASE_URL.
 */

const PREFIX = "test_warouter_";
const ORG = `${PREFIX}org`;
const OTHER_ORG = `${PREFIX}other`;
const OWNER = `${PREFIX}owner`;
const ACCOUNTANT = `${PREFIX}accountant`;
const VIEWER = `${PREFIX}viewer`;
const OUTSIDER = `${PREFIX}outsider`;
const PEOPLE = [OWNER, ACCOUNTANT, VIEWER, OUTSIDER];

const as = (userId: string, role: MemberRole, orgId = ORG) =>
  createCallerFactory(whatsappRouter)({ orgId, userId, role });

async function cleanup() {
  await db.delete(whatsappLinks).where(like(whatsappLinks.phone, "+4477009002%"));
  await db.delete(organizations).where(inArray(organizations.id, [ORG, OTHER_ORG]));
  await db.delete(users).where(inArray(users.id, PEOPLE));
}

async function link(phone: string, userId: string | null, orgId = ORG) {
  const [row] = await db
    .insert(whatsappLinks)
    .values({ phone, orgId, userId, canInvoice: true, linkedBy: "test" })
    .returning();
  return row.id;
}

describe.skipIf(!process.env.DATABASE_URL)("whatsapp settings router", () => {
  beforeAll(async () => {
    await cleanup();
    await db.insert(organizations).values([
      { id: ORG, name: "Acme Traders" },
      { id: OTHER_ORG, name: "Beta Foods" },
    ]);
    await db
      .insert(users)
      .values(PEOPLE.map((id) => ({ id, name: id.slice(PREFIX.length), email: `${id}@t.test` })));
    await db.insert(memberships).values([
      { orgId: ORG, userId: OWNER, role: "owner" },
      { orgId: ORG, userId: ACCOUNTANT, role: "accountant" },
      { orgId: ORG, userId: VIEWER, role: "viewer" },
      { orgId: OTHER_ORG, userId: OUTSIDER, role: "owner" },
    ]);
  });
  beforeEach(async () => {
    vi.stubEnv("NEXT_PUBLIC_WHATSAPP_NUMBER", "+91 98000 00000");
    await db.delete(whatsappLinks).where(like(whatsappLinks.phone, "+4477009002%"));
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(cleanup);

  it("gives an owner a single-use code, a wa.me link and a QR code for their own number", async () => {
    const r = await as(OWNER, "owner").createCode({ for: "me" });
    expect(r.message).toBe(
      `Hi pency.ai, I'm owner from Acme Traders, and here are my organization details.\n\nCompany: Acme Traders\n\nMy joining code is ${r.code.slice(0, 4)}-${r.code.slice(4)}.`,
    );
    expect(r.link).toBe(`https://wa.me/919800000000?text=${encodeURIComponent(r.message)}`);
    expect(r.qr).toMatch(/^data:image\/png;base64,/);
    expect(r.expiresAt.getTime() - Date.now()).toBeGreaterThan(23 * 60 * 60 * 1000);

    const [row] = await db
      .select()
      .from(whatsappJoinCodes)
      .where(eq(whatsappJoinCodes.code, r.code));
    expect(row).toMatchObject({ orgId: ORG, userId: OWNER, createdBy: OWNER, canInvoice: true });
    expect(row.usedAt).toBeNull();
  });

  it("lets an owner make a code for a teammate with the access they choose", async () => {
    const r = await as(OWNER, "owner").createCode({
      for: "teammate",
      userId: VIEWER,
      canInvoice: false,
    });
    const [row] = await db
      .select()
      .from(whatsappJoinCodes)
      .where(eq(whatsappJoinCodes.code, r.code));
    expect(row).toMatchObject({ orgId: ORG, userId: VIEWER, canInvoice: false });

    const nobody = await as(OWNER, "owner").createCode({ for: "teammate", canInvoice: true });
    expect(nobody.canInvoice).toBe(true);

    await expect(
      as(OWNER, "owner").createCode({ for: "teammate", userId: OUTSIDER, canInvoice: true }),
    ).rejects.toThrow(/isn't on the team/);
  });

  it("lets an accountant link only their own number", async () => {
    const r = await as(ACCOUNTANT, "accountant").createCode({ for: "me" });
    expect(r.code).toHaveLength(8);
    await expect(
      as(ACCOUNTANT, "accountant").createCode({ for: "teammate", canInvoice: true }),
    ).rejects.toThrow(/Only an owner/);
  });

  it("keeps viewers out", async () => {
    const viewer = as(VIEWER, "viewer");
    await link("+447700900201", OWNER);
    expect(await viewer.status()).toMatchObject({ canManage: false, links: [] });
    await expect(viewer.createCode({ for: "me" })).rejects.toThrow(/read-only/);
  });

  it("says so when FinAI's number isn't configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_WHATSAPP_NUMBER", "");
    expect(await as(OWNER, "owner").status()).toMatchObject({ configured: false });
    await expect(as(OWNER, "owner").createCode({ for: "me" })).rejects.toThrow(/isn't configured/);
  });

  it("lists this org's numbers masked to the last 4 digits", async () => {
    await link("+447700900211", OWNER);
    await link("+447700900212", null);
    await link("+447700900213", OUTSIDER, OTHER_ORG);

    const status = await as(ACCOUNTANT, "accountant").status();
    expect(status.links.map((l) => l.number).sort()).toEqual(["•••• 0211", "•••• 0212"]);
    expect(JSON.stringify(status)).not.toContain("7700900");
    expect(status.links.find((l) => l.number === "•••• 0211")).toMatchObject({
      userName: "owner",
      canInvoice: true,
      isMine: false,
    });
  });

  it("lets an owner remove any number, and an accountant only their own", async () => {
    const owners = await link("+447700900221", OWNER);
    const accountants = await link("+447700900222", ACCOUNTANT);
    const elsewhere = await link("+447700900223", OUTSIDER, OTHER_ORG);

    await expect(as(ACCOUNTANT, "accountant").unlink({ id: owners })).rejects.toThrow(
      /Only an owner/,
    );
    expect(await as(ACCOUNTANT, "accountant").unlink({ id: accountants })).toEqual({ ok: true });
    expect(await as(OWNER, "owner").unlink({ id: owners })).toEqual({ ok: true });
    await expect(as(OWNER, "owner").unlink({ id: elsewhere })).rejects.toThrow(/isn't linked/);

    const left = await db.select({ id: whatsappLinks.id }).from(whatsappLinks);
    expect(left.map((l) => l.id)).toContain(elsewhere);
    expect(left.map((l) => l.id)).not.toContain(owners);
    expect(left.map((l) => l.id)).not.toContain(accountants);
  });
});
