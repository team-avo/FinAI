import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const claimed = vi.hoisted(() => new Set<string>());
const handleWhatsAppMessage = vi.hoisted(() => vi.fn());
const scheduled = vi.hoisted(() => [] as (() => unknown)[]);

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (fn: () => unknown) => scheduled.push(fn),
}));
vi.mock("@/lib/whatsapp/handle-message", () => ({ handleWhatsAppMessage }));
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

const message = { id: "wamid.1", from: "919800000001", type: "text", text: { body: "hi" } };
const payload = (m: unknown) =>
  JSON.stringify({ entry: [{ changes: [{ value: { messages: [m] } }] }] });
const post = (body: string, headers: Record<string, string> = {}) =>
  POST(new NextRequest("http://localhost/api/whatsapp/webhook", { method: "POST", body, headers }));

beforeEach(() => {
  claimed.clear();
  scheduled.length = 0;
  vi.clearAllMocks();
  // Ignore a real app secret in .env.local; the signature tests set their own.
  vi.stubEnv("WHATSAPP_APP_SECRET", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/whatsapp/webhook", () => {
  it("answers Meta straight away and handles the message afterwards", async () => {
    const res = await post(payload(message));
    expect(res.status).toBe(200);
    expect(handleWhatsAppMessage).not.toHaveBeenCalled();

    await scheduled[0]();
    expect(handleWhatsAppMessage).toHaveBeenCalledWith(message);
  });

  it("hands over messages from any number: linking and routing happen in the handler", async () => {
    // A number that isn't linked yet must still reach the handler, which links
    // it on "JOIN <code>" or sends the one "not linked" reply. The claim row is
    // what the handler counts to answer an unknown number only once a day.
    const join = {
      id: "wamid.join",
      from: "447700900123",
      type: "text",
      text: { body: "JOIN K7QW2MHD" },
    };
    expect((await post(payload(join))).status).toBe(200);
    expect(claimed.has("wamid.join")).toBe(true);

    await scheduled[0]();
    expect(handleWhatsAppMessage).toHaveBeenCalledWith(join);
  });

  it("acts on a message Meta delivers twice only once", async () => {
    await post(payload(message));
    const again = await post(payload(message));
    expect(again.status).toBe(200);
    expect(scheduled).toHaveLength(1);
  });

  it("ignores delivery and read receipts", async () => {
    const receipt = JSON.stringify({
      entry: [{ changes: [{ value: { statuses: [{ status: "read" }] } }] }],
    });
    expect((await post(receipt)).status).toBe(200);
    expect(scheduled).toHaveLength(0);
  });

  it("rejects a message that isn't signed with the app secret, once one is set", async () => {
    vi.stubEnv("WHATSAPP_APP_SECRET", "test-secret");
    const body = payload(message);

    expect((await post(body, { "x-hub-signature-256": "sha256=forged" })).status).toBe(401);
    expect((await post(body)).status).toBe(401);
    expect(scheduled).toHaveLength(0);

    const signature = `sha256=${createHmac("sha256", "test-secret").update(body).digest("hex")}`;
    expect((await post(body, { "x-hub-signature-256": signature })).status).toBe(200);
    expect(scheduled).toHaveLength(1);
  });

  it("requires a signature in production even if the secret is missing", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WHATSAPP_APP_SECRET", "");
    expect((await post(payload(message))).status).toBe(401);
  });
});
