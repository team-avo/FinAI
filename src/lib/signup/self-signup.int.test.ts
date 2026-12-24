import { eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Self sign-up end to end against a real Postgres: the WhatsApp code, the
 * account and company it makes, the business, software and password steps,
 * and signing in again with a code. WhatsApp and email are faked, so nothing
 * is sent. Everything it writes uses +91999000… numbers or an
 * @signup-test.example email and is deleted afterwards. Skipped without
 * DATABASE_URL.
 */

const sent = vi.hoisted(() => ({
  codes: [] as { to: string; code: string }[],
  emails: [] as unknown[],
}));

vi.mock("@/lib/whatsapp/client", () => ({
  sendTemplateMessage: vi.fn(
    async (args: { to: string; components: { parameters: { text: string }[] }[] }) => {
      sent.codes.push({ to: args.to, code: args.components[0].parameters[0].text });
      return { messages: [{ id: `wamid.test-${sent.codes.length}` }] };
    },
  ),
}));
vi.mock("@/lib/email/resend", () => ({
  emailConfigured: () => true,
  sendVerifyEmail: vi.fn(async (args: unknown) => {
    sent.emails.push({ kind: "verify", ...(args as object) });
  }),
  sendJoinRequestEmail: vi.fn(async (args: unknown) => {
    sent.emails.push({ kind: "join", ...(args as object) });
  }),
}));

const { auth } = await import("@/lib/auth");
const { db } = await import("@/lib/db/client");
const schema = await import("@/lib/db/schema");
const codes = await import("./codes");
const { createCallerFactory } = await import("@/lib/trpc/init");
const { selfSignupRouter } = await import("@/lib/trpc/routers/self-signup");

const DOMAIN = "@signup-test.example";
const PHONE_A = "+919990001001";
const PHONE_B = "+919990001002";
const IP = "203.0.113.7";

const publicCaller = () =>
  createCallerFactory(selfSignupRouter)({ orgId: "", userId: null, role: null, ip: IP });
const ownerCaller = (userId: string, orgId: string) =>
  createCallerFactory(selfSignupRouter)({ orgId, userId, role: "owner", ip: IP });

const lastCode = () => sent.codes[sent.codes.length - 1].code;

async function verify(codeId: string, code: string) {
  return auth.api.verifyWhatsAppCode({
    body: { codeId, code },
    headers: new Headers(),
    asResponse: true,
  });
}

async function clean() {
  const people = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(like(schema.users.email, `%${DOMAIN}`));
  const ids = people.map((p) => p.id);
  if (ids.length) {
    await db.delete(schema.organizations).where(
      inArray(
        schema.organizations.id,
        ids.map((id) => `org_${id}`),
      ),
    );
    await db.delete(schema.users).where(inArray(schema.users.id, ids));
  }
  await db.delete(schema.whatsappLinks).where(like(schema.whatsappLinks.phone, "+91999000%"));
  await db.delete(schema.whatsappCodes).where(like(schema.whatsappCodes.phone, "+91999000%"));
}

describe.skipIf(!process.env.DATABASE_URL)("self sign-up", () => {
  const prevTemplate = process.env.WHATSAPP_CODE_TEMPLATE;
  const prevLookup = process.env.GST_LOOKUP_PROVIDER;
  let userId = "";
  let orgId = "";

  beforeAll(async () => {
    process.env.WHATSAPP_CODE_TEMPLATE = "test_code";
    process.env.GST_LOOKUP_PROVIDER = "demo";
    await clean();
  });
  afterAll(async () => {
    await clean();
    process.env.WHATSAPP_CODE_TEMPLATE = prevTemplate;
    process.env.GST_LOOKUP_PROVIDER = prevLookup;
  });
  beforeEach(() => {
    sent.emails.length = 0;
  });

  it("sends a code to the WhatsApp number, and not another one straight away", async () => {
    const res = await publicCaller().sendCode({
      name: "Meera Nair",
      email: `meera${DOMAIN}`,
      phone: "99900 01001",
      consent: true,
      plan: "pro",
    });
    expect(res?.kind).toBe("sent");
    expect(sent.codes.at(-1)?.to).toBe("919990001001");
    await expect(
      publicCaller().sendCode({
        name: "Meera Nair",
        email: `meera${DOMAIN}`,
        phone: "9990001001",
        consent: true,
      }),
    ).rejects.toThrow(/just sent a code/);
  });

  it("counts wrong codes down, then makes the account with the right one", async () => {
    const [row] = await db
      .select()
      .from(schema.whatsappCodes)
      .where(eq(schema.whatsappCodes.phone, PHONE_A))
      .limit(1);
    const right = lastCode();
    const wrong = right === "000000" ? "111111" : "000000";

    const bad = await verify(row.id, wrong);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "wrong", triesLeft: 4 });

    const good = await verify(row.id, right);
    expect(good.status).toBe(200);
    expect(good.headers.get("set-cookie")).toContain("session_token");

    // Used up: the same code can't be used twice.
    const again = await verify(row.id, right);
    expect(again.status).toBe(400);

    const [user] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, `meera${DOMAIN}`));
    expect(user).toMatchObject({ name: "Meera Nair", emailVerified: false });
    userId = user.id;
    orgId = `org_${user.id}`;

    const [org] = await db
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.id, orgId));
    expect(org).toMatchObject({ plan: "pro", phone: PHONE_A, email: `meera${DOMAIN}` });
    const [link] = await db
      .select()
      .from(schema.whatsappLinks)
      .where(eq(schema.whatsappLinks.phone, PHONE_A));
    expect(link).toMatchObject({ orgId, userId, canInvoice: true });
    const [membership] = await db
      .select()
      .from(schema.memberships)
      .where(eq(schema.memberships.userId, userId));
    expect(membership).toMatchObject({ orgId, role: "owner" });
  });

  it("knows the email and number now have an account", async () => {
    const byEmail = await publicCaller().sendCode({
      name: "Someone",
      email: `MEERA${DOMAIN}`,
      phone: "9990001009",
      consent: true,
    });
    expect(byEmail).toEqual({ kind: "existing" });
    const byPhone = await publicCaller().sendCode({
      name: "Someone",
      email: `other${DOMAIN}`,
      phone: "9990001001",
      consent: true,
    });
    expect(byPhone).toEqual({ kind: "existing" });
  });

  it("starts at the business step and fills it in from the GST record", async () => {
    const me = ownerCaller(userId, orgId);
    expect((await me.state())?.step).toBe("business");

    expect(await me.checkGstin({ gstin: "29ABCFK1234L1Z5" })).toEqual({
      kind: "invalid",
      reason: "check",
    });
    const cancelled = await me.checkGstin({ gstin: "29ABCFK5678L1ZL" });
    expect(cancelled).toMatchObject({
      kind: "found",
      record: { active: false, status: "Cancelled" },
    });
    await expect(
      me.saveBusiness({
        kind: "gst",
        gstin: "29ABCFK5678L1ZL",
        legalName: "Kaveri Prints LLP",
        address: "somewhere",
      }),
    ).rejects.toThrow(/cancelled/);

    const found = await me.checkGstin({ gstin: "29abcfk1234l1z9" });
    expect(found).toMatchObject({
      kind: "found",
      derived: { pan: "ABCFK1234L", state: "Karnataka" },
      record: { legalName: "Kaveri Design Studio LLP", active: true },
    });
    // What was typed loses to the GST record.
    await me.saveBusiness({
      kind: "gst",
      gstin: "29ABCFK1234L1Z9",
      legalName: "Typo LLP",
      address: "typed",
    });

    const [org] = await db
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.id, orgId));
    expect(org).toMatchObject({
      name: "Kaveri Design Studio LLP",
      gstin: "29ABCFK1234L1Z9",
      pan: "ABCFK1234L",
      state: "Karnataka",
      stateCode: "29",
      pincode: "560025",
    });
    expect((await me.state())?.step).toBe("software");
  });

  it("lets a second person ask the owner to join, without saying who the owner is", async () => {
    const res = await publicCaller().sendCode({
      name: "Ravi Kumar",
      email: `ravi${DOMAIN}`,
      phone: "9990001002",
      consent: true,
    });
    expect(res?.kind).toBe("sent");
    if (res?.kind !== "sent") return;
    expect((await verify(res.codeId, lastCode())).status).toBe(200);
    const [ravi] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, `ravi${DOMAIN}`));
    const raviCaller = ownerCaller(ravi.id, `org_${ravi.id}`);

    expect(await raviCaller.checkGstin({ gstin: "29ABCFK1234L1Z9" })).toEqual({
      kind: "taken",
      gstin: "29ABCFK1234L1Z9",
    });
    expect(await raviCaller.askToJoin({ gstin: "29ABCFK1234L1Z9" })).toEqual({ sent: true });
    expect(sent.emails).toEqual([
      expect.objectContaining({
        kind: "join",
        to: `meera${DOMAIN}`,
        orgName: "Kaveri Design Studio LLP",
        requesterName: "Ravi Kumar",
        requesterPhone: "+91 99900 01002",
      }),
    ]);
    // Asking again doesn't email the owner again.
    expect(await raviCaller.askToJoin({ gstin: "29ABCFK1234L1Z9" })).toEqual({ sent: true });
    expect(sent.emails).toHaveLength(1);
  });

  it("skips the software, refuses a weak password, then finishes", async () => {
    const me = ownerCaller(userId, orgId);
    await me.skipSoftware();
    expect(await me.state()).toMatchObject({ step: "password", softwareSkipped: true });

    await expect(me.setPassword({ password: "meera12345678" })).rejects.toThrow(/rules/);
    await me.setPassword({ password: "river-stone-42-blue" });

    expect(await me.state()).toBeNull();
    const [row] = await db
      .select()
      .from(schema.orgSignups)
      .where(eq(schema.orgSignups.orgId, orgId));
    expect(row.completedAt).toBeInstanceOf(Date);
    expect(sent.emails).toEqual([
      expect.objectContaining({ kind: "verify", to: `meera${DOMAIN}` }),
    ]);

    // The password works for signing in.
    const signIn = await auth.api.signInEmail({
      body: { email: `meera${DOMAIN}`, password: "river-stone-42-blue" },
      asResponse: true,
    });
    expect(signIn.status).toBe(200);

    // Finished: the sign-up steps are closed.
    await expect(me.skipSoftware()).rejects.toThrow(/already finished/);
  });

  it("signs the owner in again with a code to their number", async () => {
    // Past the 30-second wait since the sign-up code.
    await db
      .update(schema.whatsappCodes)
      .set({ createdAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.whatsappCodes.phone, PHONE_A));
    const res = await publicCaller().sendSignInCode({ who: `meera${DOMAIN}` });
    expect(res).toMatchObject({ kind: "sent", to: "+91 ••••• •1001" });
    if (res?.kind !== "sent") return;
    const ok = await verify(res.codeId, lastCode());
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, purpose: "signin" });

    // Unknown details get the same kind of answer, with nothing sent.
    const before = sent.codes.length;
    expect(await publicCaller().sendSignInCode({ who: `nobody${DOMAIN}` })).toEqual({
      kind: "no_number",
    });
    expect(sent.codes.length).toBe(before);
  });

  it("notes when WhatsApp couldn't deliver a code", async () => {
    const [row] = await db
      .select()
      .from(schema.whatsappCodes)
      .where(eq(schema.whatsappCodes.phone, PHONE_B))
      .limit(1);
    expect(row.messageId).toBeTruthy();
    await codes.markCodeUndelivered(row.messageId as string, 131026);
    expect(await publicCaller().codeStatus({ codeId: row.id })).toEqual({
      error: "not_on_whatsapp",
    });
  });

  it("pauses a number after five wrong codes", async () => {
    const phone = "+919990001003";
    const now = new Date();
    const issued = await codes.issueCode({
      purpose: "signup",
      phone,
      name: "P",
      email: `p${DOMAIN}`,
      now,
    });
    const right = lastCode();
    const wrong = right === "000000" ? "111111" : "000000";
    for (let i = 0; i < 4; i++) {
      await expect(codes.redeemCode(issued.id, wrong, now)).rejects.toMatchObject({
        kind: "wrong",
        extra: { triesLeft: 4 - i },
      });
    }
    await expect(codes.redeemCode(issued.id, wrong, now)).rejects.toMatchObject({ kind: "paused" });
    // Even the right code waits out the pause.
    await expect(codes.redeemCode(issued.id, right, now)).rejects.toMatchObject({ kind: "paused" });
    await expect(
      codes.issueCode({ purpose: "signup", phone, now: new Date(now.getTime() + 60_000) }),
    ).rejects.toMatchObject({ kind: "paused" });
  });
});
