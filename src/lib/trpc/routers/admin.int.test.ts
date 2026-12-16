import { eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import {
  invites,
  memberships,
  organizations,
  platformAdmins,
  signupRequests,
  users,
} from "@/lib/db/schema";
import { createCallerFactory } from "../init";
import { adminRouter, SIGNUPS_PAGE_SIZE } from "./admin";
import { homeRouter } from "./home";
import { membersRouter } from "./members";

/**
 * The super-admin portal's API, against a real Postgres. Everything it writes
 * uses the "Zqtest" marker or an @admin-test.example email and is deleted
 * afterwards. Skipped without DATABASE_URL.
 */

const MARK = "Zqtest";
const DOMAIN = "@admin-test.example";
const ADMIN = { id: "zqtest-admin", name: "Asha Admin", email: `asha${DOMAIN}` };
const MEMBER = { id: "zqtest-member", name: "Mo Member", email: `mo${DOMAIN}` };

const callerFor = (userId: string | null) =>
  createCallerFactory(adminRouter)({ orgId: "", userId, role: userId ? "owner" : null });

const signup = (n: number, over: Partial<typeof signupRequests.$inferInsert> = {}) => ({
  plan: "basic" as const,
  companyName: `${MARK} Company ${n}`,
  businessType: "LLP",
  contactName: `Contact ${n}`,
  email: `c${n}${DOMAIN}`,
  phone: "+919876500001",
  address: "1 Test Lane",
  city: "Pune",
  state: "Maharashtra",
  pincode: "411001",
  accountingSoftware: "Zoho Books",
  consentAt: new Date(),
  ipHash: "f".repeat(64),
  // Spread a minute apart so "newest first" is well defined.
  createdAt: new Date(Date.now() - n * 60_000),
  ...over,
});

const clean = async () => {
  // Companies created by approving a test sign-up go too (their invites,
  // memberships and chart of accounts cascade).
  const orgIds = (
    await db
      .select({ orgId: signupRequests.orgId })
      .from(signupRequests)
      .where(like(signupRequests.email, `%${DOMAIN}`))
  ).flatMap((r) => (r.orgId ? [r.orgId] : []));
  await db.delete(signupRequests).where(like(signupRequests.email, `%${DOMAIN}`));
  if (orgIds.length) await db.delete(organizations).where(inArray(organizations.id, orgIds));
  await db.delete(users).where(like(users.email, `%${DOMAIN}`));
  await db.delete(users).where(inArray(users.id, [ADMIN.id, MEMBER.id]));
};

describe.skipIf(!process.env.DATABASE_URL)("super-admin portal API", () => {
  let before: Awaited<ReturnType<ReturnType<typeof callerFor>["signups"]["summary"]>>;

  beforeAll(async () => {
    await clean();
    await db.insert(users).values([ADMIN, MEMBER]);
    await db.insert(platformAdmins).values({ userId: ADMIN.id, grantedBy: "test" });
    before = await callerFor(ADMIN.id).signups.summary();
    await db
      .insert(signupRequests)
      .values([
        signup(1, { plan: "pro", gstin: "27ABCDE1234F1Z5", city: "Mumbai" }),
        signup(2, { status: "contacted" }),
        signup(3, { plan: "exclusive", status: "approved" }),
        signup(4, { companyName: `${MARK} 100% Organic` }),
        ...Array.from({ length: SIGNUPS_PAGE_SIZE }, (_, i) => signup(10 + i)),
      ]);
  });
  afterAll(clean);

  it("is closed to everyone but super admins", async () => {
    await expect(callerFor(null).signups.list({})).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    for (const call of [
      () => callerFor(MEMBER.id).signups.list({}),
      () => callerFor(MEMBER.id).signups.summary(),
      () => callerFor(MEMBER.id).signups.setStatus({ id: "x", status: "contacted" }),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(await callerFor(null).access()).toEqual({ isSuperAdmin: false });
    expect(await callerFor(MEMBER.id).access()).toEqual({ isSuperAdmin: false });
    expect(await callerFor(ADMIN.id).access()).toEqual({ isSuperAdmin: true });
  });

  it("counts sign-ups by status and plan", async () => {
    const now = await callerFor(ADMIN.id).signups.summary();
    // Only counts no other test file touches are compared before and after;
    // the sign-up tests add and remove "new" / "pro" rows in parallel.
    expect(now.statuses.contacted - before.statuses.contacted).toBe(1);
    expect(now.statuses.approved - before.statuses.approved).toBe(1);
    expect(now.plans.exclusive - before.plans.exclusive).toBe(1);
    const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
    expect(sum(now.statuses)).toBe(now.total);
    expect(sum(now.plans)).toBe(now.total);
    expect(now.lastWeek).toBeGreaterThanOrEqual(SIGNUPS_PAGE_SIZE + 4);
  });

  it("lists newest first, a page at a time, without the IP hash", async () => {
    const admin = callerFor(ADMIN.id);
    const first = await admin.signups.list({ search: MARK });
    expect(first.total).toBe(SIGNUPS_PAGE_SIZE + 4);
    expect(first.rows).toHaveLength(SIGNUPS_PAGE_SIZE);
    expect(first.rows[0].companyName).toBe(`${MARK} Company 1`);
    expect(first.rows[0]).not.toHaveProperty("ipHash");
    const second = await admin.signups.list({ search: MARK, page: 2 });
    expect(second.rows).toHaveLength(4);
  });

  it("filters by status, plan and search", async () => {
    const admin = callerFor(ADMIN.id);
    const names = async (input: Parameters<typeof admin.signups.list>[0]) =>
      (await admin.signups.list({ search: MARK, ...input })).rows.map((r) => r.companyName);

    expect(await names({ status: "contacted" })).toEqual([`${MARK} Company 2`]);
    expect(await names({ plan: "exclusive" })).toEqual([`${MARK} Company 3`]);
    // Search covers email, GSTIN and city too, case-insensitively.
    expect((await admin.signups.list({ search: `C2${DOMAIN}` })).rows).toHaveLength(1);
    expect(
      (await admin.signups.list({ search: "27abcde" })).rows.map((r) => r.companyName),
    ).toContain(`${MARK} Company 1`);
    expect(
      (await admin.signups.list({ search: "mumbai" })).rows.map((r) => r.companyName),
    ).toContain(`${MARK} Company 1`);
    // A % typed into search is matched literally, not as a wildcard.
    expect(await names({ search: "100%" })).toEqual([`${MARK} 100% Organic`]);
  });

  it("records who changed a status, and when", async () => {
    const admin = callerFor(ADMIN.id);
    const [row] = (await admin.signups.list({ search: `c1${DOMAIN}` })).rows;
    expect(row.statusChangedAt).toBeNull();

    await expect(admin.signups.setStatus({ id: row.id, status: "contacted" })).resolves.toEqual({
      id: row.id,
      status: "contacted",
    });
    const [after] = (await admin.signups.list({ search: `c1${DOMAIN}` })).rows;
    expect(after.status).toBe("contacted");
    expect(after.statusChangedAt).toBeInstanceOf(Date);
    expect(after.statusChangedByName).toBe(ADMIN.name);

    await expect(
      admin.signups.setStatus({ id: "no-such-signup", status: "rejected" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe.skipIf(!process.env.DATABASE_URL)("approving a sign-up", () => {
  const OWNER_EMAIL = `owner${DOMAIN}`;
  // Not a real secret: a throwaway password for a test account deleted below.
  const PASSWORD = `pw-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  const members = (userId: string | null) =>
    createCallerFactory(membersRouter)({ orgId: "", userId, role: null });

  beforeAll(async () => {
    // No email service in tests: approval must still work and hand back the link.
    vi.stubEnv("RESEND_API_KEY", "");
    await clean();
    await db.insert(users).values([ADMIN, MEMBER]);
    await db.insert(platformAdmins).values({ userId: ADMIN.id, grantedBy: "test" });
    await db.insert(signupRequests).values(
      signup(50, {
        plan: "pro",
        companyName: `${MARK} Approved Pvt Ltd`,
        contactName: "Priya Owner",
        email: OWNER_EMAIL,
        gstin: "27ABCDE1234F1Z5",
        pan: "ABCDE1234F",
      }),
    );
  });
  afterAll(async () => {
    await clean();
    vi.unstubAllEnvs();
  });

  it("creates the company, an owner invite, and a link to set a password", async () => {
    const admin = callerFor(ADMIN.id);
    const [row] = (await admin.signups.list({ search: OWNER_EMAIL })).rows;

    await expect(callerFor(MEMBER.id).signups.approve({ id: row.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    const out = await admin.signups.approve({ id: row.id });
    expect(out.emailed).toBe(false);
    expect(out.emailProblem).toMatch(/RESEND_API_KEY/);
    expect(out.url).toMatch(/\/invite\/[0-9a-f]{48}$/);
    expect(out.expiresAt.getTime()).toBeGreaterThan(Date.now() + 13 * 86_400_000);

    const [after] = (await admin.signups.list({ search: OWNER_EMAIL })).rows;
    expect(after).toMatchObject({
      status: "approved",
      inviteStatus: "pending",
      inviteEmailedAt: null,
    });
    expect(after.statusChangedByName).toBe(ADMIN.name);

    const [org] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, after.orgId as string));
    expect(org).toMatchObject({
      name: `${MARK} Approved Pvt Ltd`,
      gstin: "27ABCDE1234F1Z5",
      stateCode: "27",
      email: OWNER_EMAIL,
    });
    const [inv] = await db.select().from(invites).where(eq(invites.orgId, org.id));
    expect(inv).toMatchObject({ email: OWNER_EMAIL, role: "owner", invitedBy: ADMIN.id });

    // Approving twice, or setting a status by hand afterwards, is refused.
    await expect(admin.signups.approve({ id: row.id })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(admin.signups.setStatus({ id: row.id, status: "rejected" })).rejects.toMatchObject(
      { code: "CONFLICT" },
    );

    // The copy-link button gets the same link.
    expect((await admin.signups.inviteLink({ id: row.id })).url).toBe(out.url);
  });

  it("lets the owner set a password once, and joins them to the company", async () => {
    const [row] = (await callerFor(ADMIN.id).signups.list({ search: OWNER_EMAIL })).rows;
    const [inv] = await db
      .select()
      .from(invites)
      .where(eq(invites.id, row.inviteId as string));

    const info = await members(null).inviteInfo({ token: inv.token });
    expect(info).toMatchObject({
      orgName: `${MARK} Approved Pvt Ltd`,
      email: OWNER_EMAIL,
      role: "owner",
      status: "pending",
      expired: false,
      hasAccount: false,
      suggestedName: "Priya Owner",
    });

    await expect(
      members(null).acceptInviteNewAccount({ token: inv.token, name: "Priya", password: "short" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      members(null).acceptInviteNewAccount({ token: "nope", name: "Priya", password: PASSWORD }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    await expect(
      members(null).acceptInviteNewAccount({
        token: inv.token,
        name: "Priya Owner",
        password: PASSWORD,
      }),
    ).resolves.toEqual({ email: OWNER_EMAIL });

    const [user] = await db.select().from(users).where(eq(users.email, OWNER_EMAIL));
    const [m] = await db.select().from(memberships).where(eq(memberships.userId, user.id));
    expect(m).toMatchObject({ orgId: row.orgId, role: "owner" });

    // The link works once.
    await expect(
      members(null).acceptInviteNewAccount({ token: inv.token, name: "Again", password: PASSWORD }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await db.select().from(users).where(eq(users.email, OWNER_EMAIL))).toHaveLength(1);

    // The portal shows the account as active; nothing is left to resend.
    const [after] = (await callerFor(ADMIN.id).signups.list({ search: OWNER_EMAIL })).rows;
    expect(after.inviteStatus).toBe("accepted");
    await expect(callerFor(ADMIN.id).signups.resendEmail({ id: row.id })).rejects.toMatchObject({
      code: "CONFLICT",
    });

    // Their dashboard shows their company and plan.
    const home = await createCallerFactory(homeRouter)({
      orgId: row.orgId as string,
      userId: user.id,
      role: "owner",
    }).overview();
    expect(home).toMatchObject({
      company: {
        name: `${MARK} Approved Pvt Ltd`,
        gstin: "27ABCDE1234F1Z5",
        place: "Pune, Maharashtra",
      },
      me: { name: "Priya Owner", email: OWNER_EMAIL, role: "owner" },
      plan: "pro",
      zoho: { connected: false },
      whatsappUsed: false,
      approvals: { pending: 0, reviewedThisMonth: 0, total: 0 },
    });
    expect(home.approvedAt).toBeInstanceOf(Date);
  });

  it("only exposes a company's data to its own members", async () => {
    // The overview is scoped by the caller's org; another org sees its own.
    const other = await createCallerFactory(homeRouter)({
      orgId: "zqtest-no-such-org",
      userId: MEMBER.id,
      role: "owner",
    }).overview();
    expect(other.company.name).toBe("Your company");
    expect(other.plan).toBeNull();
    expect(other.me.email).toBe(MEMBER.email);
  });
});
