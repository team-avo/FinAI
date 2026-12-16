import { like } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { signupRequests } from "@/lib/db/schema";
import type { SignupInput } from "@/lib/signups/rules";
import { createCallerFactory } from "../init";
import { SIGNUPS_PER_IP_PER_HOUR, signupsRouter } from "./signups";

/**
 * The landing page's public sign-up, against a real Postgres. Every row this
 * test writes uses an @signup-test.example email and is deleted afterwards.
 * Skipped without DATABASE_URL.
 */

const DOMAIN = "@signup-test.example";

const valid: SignupInput = {
  plan: "pro",
  companyName: "  Sample Traders Pvt Ltd ",
  businessType: "Private limited company",
  industry: "",
  gstin: "27abcde1234f1z5",
  pan: "",
  turnover: "₹1.5 crore – ₹5 crore",
  fullName: "Test Owner",
  role: "",
  email: `Owner${DOMAIN}`,
  phone: "9876500001",
  address: "12 Sample Road",
  city: "Pune",
  state: "Maharashtra",
  pin: "411001",
  books: "Zoho Books",
  users: "",
  invoices: "50–200",
  consent: true,
  website: "",
};

const callerFor = (ip: string | null) =>
  createCallerFactory(signupsRouter)({ orgId: "", userId: null, role: null, ip });

const testRows = () =>
  db
    .select()
    .from(signupRequests)
    .where(like(signupRequests.email, `%${DOMAIN}`));

const clean = () => db.delete(signupRequests).where(like(signupRequests.email, `%${DOMAIN}`));

describe.skipIf(!process.env.DATABASE_URL)("landing page sign-up", () => {
  beforeEach(clean);
  afterAll(clean);

  it("saves a sign-up, tidied up", async () => {
    await expect(callerFor("203.0.113.7").create(valid)).resolves.toEqual({ ok: true });

    const [row] = await testRows();
    expect(row).toMatchObject({
      plan: "pro",
      status: "new",
      companyName: "Sample Traders Pvt Ltd",
      industry: null,
      gstin: "27ABCDE1234F1Z5",
      pan: null,
      turnover: "₹1.5 crore – ₹5 crore",
      contactName: "Test Owner",
      contactRole: null,
      email: `owner${DOMAIN}`,
      phone: "+919876500001",
      pincode: "411001",
      accountingSoftware: "Zoho Books",
      teamSize: null,
      invoicesPerMonth: "50–200",
    });
    expect(row.consentAt).toBeInstanceOf(Date);
    // The IP is kept only as a hash.
    expect(row.ipHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain("203.0.113.7");
  });

  it("rejects details the form would not allow, and saves nothing", async () => {
    const caller = callerFor(null);
    const bad: Partial<Record<keyof SignupInput, unknown>>[] = [
      { gstin: "27ABCDE1234" },
      { pan: "ABC" },
      { phone: "12345" },
      { pin: "011001" },
      { email: "not-an-email" },
      { businessType: "Something else" },
      { state: "Atlantis" },
      { plan: "enterprise" },
      { consent: false },
      { companyName: "   " },
    ];
    for (const change of bad) {
      await expect(
        caller.create({ ...valid, ...change } as SignupInput),
        JSON.stringify(change),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(await testRows()).toHaveLength(0);
  });

  it("answers bots that fill the hidden field, but saves nothing", async () => {
    await expect(
      callerFor("203.0.113.8").create({ ...valid, website: "http://spam.example" }),
    ).resolves.toEqual({ ok: true });
    expect(await testRows()).toHaveLength(0);
  });

  it(`allows ${SIGNUPS_PER_IP_PER_HOUR} sign-ups an hour from one IP`, async () => {
    const caller = callerFor("203.0.113.9");
    for (let i = 0; i < SIGNUPS_PER_IP_PER_HOUR; i++) {
      await caller.create({ ...valid, email: `owner${i}${DOMAIN}` });
    }
    await expect(caller.create({ ...valid, email: `extra${DOMAIN}` })).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
    // Another network is unaffected.
    await expect(
      callerFor("198.51.100.4").create({ ...valid, email: `other${DOMAIN}` }),
    ).resolves.toEqual({ ok: true });

    const rows = await testRows();
    expect(rows).toHaveLength(SIGNUPS_PER_IP_PER_HOUR + 1);
    expect(rows.map((r) => r.email)).not.toContain(`extra${DOMAIN}`);
  });
});
