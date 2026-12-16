import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const claimed = vi.hoisted(() => new Set<string>());
const handleInboundBillEmail = vi.hoisted(() => vi.fn());
const scheduled = vi.hoisted(() => [] as (() => unknown)[]);

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (fn: () => unknown) => scheduled.push(fn),
}));
vi.mock("@/lib/bills/inbound", () => ({ handleInboundBillEmail }));
vi.mock("@/lib/db/client", () => ({
  db: {
    insert: () => ({
      values: (v: { id: string }) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            if (claimed.has(v.id)) return [];
            claimed.add(v.id);
            return [{ id: v.id }];
          },
        }),
      }),
    }),
  },
}));

import { POST } from "./route";

// Resend signs webhooks with Svix: HMAC-SHA256 over "id.timestamp.body",
// keyed with the base64 part of the "whsec_…" secret.
const KEY = Buffer.from("test-webhook-signing-key-0123456789");
const SECRET = `whsec_${KEY.toString("base64")}`;

function sign(body: string, opts: { id?: string; timestamp?: number; key?: Buffer } = {}) {
  const id = opts.id ?? "msg_1";
  const timestamp = String(opts.timestamp ?? Math.floor(Date.now() / 1000));
  const sig = createHmac("sha256", opts.key ?? KEY)
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64");
  return { "svix-id": id, "svix-timestamp": timestamp, "svix-signature": `v1,${sig}` };
}

const received = (data: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: "email.received",
    created_at: "2026-12-17T10:00:00.000Z",
    data: {
      email_id: "email_1",
      from: "owner@gmail.com",
      to: ["advertout-k7m2@bills.finai.in"],
      subject: "Fwd: Invoice INV-221",
      attachments: [],
      ...data,
    },
  });

const post = (body: string, headers: Record<string, string>) =>
  POST(new NextRequest("http://localhost/api/email/inbound", { method: "POST", body, headers }));

beforeEach(() => {
  claimed.clear();
  scheduled.length = 0;
  vi.clearAllMocks();
  vi.stubEnv("RESEND_WEBHOOK_SECRET", SECRET);
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/email/inbound", () => {
  it("answers Resend straight away and reads the email afterwards", async () => {
    const body = received();
    const res = await post(body, sign(body));
    expect(res.status).toBe(200);
    expect(handleInboundBillEmail).not.toHaveBeenCalled();

    expect(scheduled).toHaveLength(1);
    await scheduled[0]();
    expect(handleInboundBillEmail).toHaveBeenCalledWith(
      expect.objectContaining({ email_id: "email_1", from: "owner@gmail.com" }),
    );
  });

  it("acts on an email once, however often Resend delivers it", async () => {
    const body = received();
    await post(body, sign(body, { id: "msg_1" }));
    const again = await post(body, sign(body, { id: "msg_2" }));
    expect(again.status).toBe(200);
    expect(scheduled).toHaveLength(1);
  });

  it("refuses a request that isn't signed with the webhook's secret", async () => {
    const body = received();
    expect((await post(body, {})).status).toBe(401);
    expect((await post(body, sign(body, { key: Buffer.from("someone else's key") }))).status).toBe(
      401,
    );
    expect((await post(received({ from: "attacker@evil.in" }), sign(body))).status).toBe(401);
    // An old signature can't be replayed.
    expect((await post(body, sign(body, { timestamp: 1_700_000_000 }))).status).toBe(401);
    expect(scheduled).toHaveLength(0);
  });

  it("refuses everything when the secret isn't set", async () => {
    vi.stubEnv("RESEND_WEBHOOK_SECRET", "");
    const body = received();
    expect((await post(body, sign(body))).status).toBe(401);
  });

  it("ignores other Resend events", async () => {
    const body = JSON.stringify({ type: "email.delivered", data: { email_id: "email_2" } });
    expect((await post(body, sign(body))).status).toBe(200);
    expect(scheduled).toHaveLength(0);
    expect(claimed.size).toBe(0);
  });
});
