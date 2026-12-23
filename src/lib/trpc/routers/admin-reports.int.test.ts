import { inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { periodFor } from "@/lib/admin/periods";
import { companyPlan } from "@/lib/billing/plan";
import { db } from "@/lib/db/client";
import {
  customerPayments,
  memberships,
  organizations,
  platformAdmins,
  signupRequests,
  users,
  whatsappLinks,
} from "@/lib/db/schema";
import { createCallerFactory } from "../init";
import { adminRouter } from "./admin";

/**
 * The super-admin reports API against a real Postgres. Everything it writes is
 * named "Zqreport…" or uses an @reports-test.example email and is deleted
 * afterwards. Skipped without DATABASE_URL.
 */

const MARK = "Zqreport";
const DOMAIN = "@reports-test.example";
const ADMIN = { id: "zqreport-admin", name: "Asha Admin", email: `asha${DOMAIN}` };
const OWNER_A = { id: "zqreport-owner-a", name: "Ravi Owner", email: `ravi${DOMAIN}` };
const VIEWER_A = { id: "zqreport-viewer-a", name: "Mo Viewer", email: `mo${DOMAIN}` };
const ORG_A = "zqreport-org-a";
const ORG_B = "zqreport-org-b";
const ORG_C = "zqreport-org-c";

const callerFor = (userId: string | null) =>
  createCallerFactory(adminRouter)({ orgId: "", userId, role: userId ? "owner" : null });

/** An instant a little after the start of a period, so it's safely inside it. */
const inside = (kind: "month" | "year", offset: number) =>
  new Date((periodFor(kind, offset).start as Date).getTime() + 2 * 60 * 60 * 1000);

const clean = async () => {
  await db.delete(organizations).where(like(organizations.name, `${MARK}%`));
  await db.delete(signupRequests).where(like(signupRequests.email, `%${DOMAIN}`));
  await db.delete(users).where(inArray(users.id, [ADMIN.id, OWNER_A.id, VIEWER_A.id]));
};

const ours = <T extends { id: string }>(rows: T[]) =>
  Object.fromEntries(rows.filter((r) => r.id.startsWith("zqreport-")).map((r) => [r.id, r]));

describe.skipIf(!process.env.DATABASE_URL)("super-admin reports API", () => {
  beforeAll(async () => {
    await clean();
    await db.insert(users).values([ADMIN, OWNER_A, VIEWER_A]);
    await db.insert(platformAdmins).values({ userId: ADMIN.id, grantedBy: "test" });
    await db.insert(organizations).values([
      // A: no plan of its own, so its sign-up's (Pro) applies.
      { id: ORG_A, name: `${MARK} Acme`, city: "Pune", state: "Maharashtra" },
      { id: ORG_B, name: `${MARK} Beta`, plan: "exclusive" },
      // C: no plan anywhere.
      { id: ORG_C, name: `${MARK} Cyan` },
    ]);
    await db.insert(signupRequests).values({
      plan: "pro",
      status: "approved",
      orgId: ORG_A,
      companyName: `${MARK} Acme`,
      businessType: "LLP",
      contactName: "Ravi Owner",
      email: `ravi${DOMAIN}`,
      phone: "+919876500001",
      address: "1 Test Lane",
      city: "Pune",
      state: "Maharashtra",
      pincode: "411001",
      accountingSoftware: "Zoho Books",
      consentAt: new Date(),
    });
    await db.insert(memberships).values([
      { orgId: ORG_A, userId: OWNER_A.id, role: "owner" },
      { orgId: ORG_A, userId: VIEWER_A.id, role: "viewer" },
    ]);
    await db
      .insert(whatsappLinks)
      .values({ phone: "+919990001234", orgId: ORG_A, canInvoice: true });
    await db.insert(customerPayments).values([
      // A: ₹1,000 this month, ₹500 three months ago, and a refunded ₹200 that doesn't count.
      {
        orgId: ORG_A,
        amount: "1000.00",
        paidAt: inside("month", 0),
        provider: "test",
        providerRef: "zq-1",
      },
      {
        orgId: ORG_A,
        amount: "500.00",
        paidAt: inside("month", -3),
        provider: "test",
        providerRef: "zq-2",
      },
      {
        orgId: ORG_A,
        amount: "200.00",
        status: "refunded",
        paidAt: inside("month", 0),
        provider: "test",
        providerRef: "zq-3",
      },
      // B: ₹3,000 two financial years ago.
      {
        orgId: ORG_B,
        amount: "3000.00",
        paidAt: inside("year", -2),
        provider: "test",
        providerRef: "zq-4",
      },
    ]);
  });
  afterAll(clean);

  it("is closed to everyone but super admins", async () => {
    await expect(callerFor(null).reports.companies({})).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    for (const call of [
      () => callerFor(OWNER_A.id).reports.companies({}),
      () => callerFor(OWNER_A.id).reports.company({ orgId: ORG_A }),
      () => callerFor(OWNER_A.id).reports.setPlan({ orgId: ORG_A, plan: "basic" }),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("lists every company with its plan, people and this month's revenue", async () => {
    const r = await callerFor(ADMIN.id).reports.companies({ kind: "month" });
    expect(r.paymentsLive).toBe(true);
    expect(r.period.label).toBe(periodFor("month").label);
    expect(r.previous?.label).toBe(periodFor("month", -1).label);

    const rows = ours(r.rows);
    expect(rows[ORG_A]).toMatchObject({
      name: `${MARK} Acme`,
      plan: "pro",
      ownerName: OWNER_A.name,
      ownerEmail: OWNER_A.email,
      members: 2,
      numbers: 1,
      revenue: 1000,
      lifetime: 1500,
      city: "Pune",
    });
    expect(rows[ORG_A].lastPaidAt?.getTime()).toBe(inside("month", 0).getTime());
    expect(rows[ORG_B]).toMatchObject({
      plan: "exclusive",
      revenue: 0,
      lifetime: 3000,
      members: 0,
    });
    expect(rows[ORG_C]).toMatchObject({ plan: null, revenue: 0, lifetime: 0, ownerName: null });
  });

  it("counts revenue in the period picked", async () => {
    const caller = callerFor(ADMIN.id);
    const earlier = ours((await caller.reports.companies({ kind: "month", offset: -3 })).rows);
    expect(earlier[ORG_A].revenue).toBe(500);

    const all = ours((await caller.reports.companies({ kind: "all" })).rows);
    expect(all[ORG_A].revenue).toBe(1500);
    expect(all[ORG_B].revenue).toBe(3000);

    const twoYearsBack = ours((await caller.reports.companies({ kind: "year", offset: -2 })).rows);
    expect(twoYearsBack[ORG_B].revenue).toBe(3000);
    expect(twoYearsBack[ORG_A].revenue).toBe(0);
  });

  it("shows one company in full", async () => {
    const d = await callerFor(ADMIN.id).reports.company({ orgId: ORG_A, kind: "month" });
    expect(d.company).toMatchObject({ name: `${MARK} Acme`, plan: "pro", ownPlan: null });
    expect(d.signup).toMatchObject({ plan: "pro", contactName: "Ravi Owner" });
    expect(d.people.map((p) => [p.name, p.role])).toEqual([
      [OWNER_A.name, "owner"],
      [VIEWER_A.name, "viewer"],
    ]);
    expect(d.numbers).toEqual([expect.objectContaining({ phone: "•••• 1234", canInvoice: true })]);
    expect(d.revenue).toMatchObject({ period: 1000, lifetime: 1500, payments: 2 });
    expect(d.revenue.months).toHaveLength(12);
    expect(d.revenue.months.at(-1)?.amount).toBe(1000);
    expect(d.revenue.months.at(-4)?.amount).toBe(500);
    expect(d.payments.map((p) => [p.amount, p.status])).toEqual(
      expect.arrayContaining([
        [1000, "paid"],
        [500, "paid"],
        [200, "refunded"],
      ]),
    );
  });

  it("changes a plan, and clearing it falls back to the sign-up's", async () => {
    const caller = callerFor(ADMIN.id);
    await caller.reports.setPlan({ orgId: ORG_A, plan: "basic" });
    expect(await companyPlan(ORG_A)).toBe("basic");
    expect(ours((await caller.reports.companies({})).rows)[ORG_A].plan).toBe("basic");

    await caller.reports.setPlan({ orgId: ORG_A, plan: null });
    expect(await companyPlan(ORG_A)).toBe("pro");
    expect(await companyPlan(ORG_C)).toBeNull();

    await expect(
      caller.reports.setPlan({ orgId: "zqreport-missing", plan: "pro" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.reports.company({ orgId: "zqreport-missing" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});
