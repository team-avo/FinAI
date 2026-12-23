import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  type GmailConnection,
  gmailConnections,
  inboundBillEmails,
  whatsappLinks,
} from "@/lib/db/schema";

/** The Gmail scan, with the database, Google and the bill reader stood in for. */

const dbMock = vi.hoisted(() => {
  type Query = { op: string; table?: unknown; set?: Record<string, unknown>; values?: unknown };
  const m = {
    queries: [] as Query[],
    resolve: (_q: Query): unknown => [],
  };
  const chain = (q: Query) => {
    m.queries.push(q);
    const c: Record<string, unknown> = {};
    for (const k of ["where", "limit", "orderBy", "returning", "onConflictDoNothing"]) {
      c[k] = () => c;
    }
    c.from = (table: unknown) => {
      q.table = table;
      return c;
    };
    c.set = (v: Record<string, unknown>) => {
      q.set = v;
      return c;
    };
    c.values = (v: unknown) => {
      q.values = v;
      return c;
    };
    // biome-ignore lint/suspicious/noThenProperty: a thenable stands in for Drizzle's query builder
    c.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
      Promise.resolve(m.resolve(q)).then(res, rej);
    return c;
  };
  return {
    m,
    db: {
      select: () => chain({ op: "select" }),
      update: (table: unknown) => chain({ op: "update", table }),
      insert: (table: unknown) => chain({ op: "insert", table }),
    },
  };
});
const google = vi.hoisted(() => ({
  refreshGmailAccessToken: vi.fn(),
  searchGmail: vi.fn(),
  getGmailMessage: vi.fn(),
  getGmailAttachment: vi.fn(),
  watchGmail: vi.fn(),
  stopWatchingGmail: vi.fn(),
  revokeGoogleToken: vi.fn(),
}));
const processBillEmail = vi.hoisted(() => vi.fn());
const sendBillNote = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/client", () => ({ db: dbMock.db }));
vi.mock("./google", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./google")>()),
  ...google,
}));
vi.mock("@/lib/bills/inbound", () => ({ processBillEmail }));
vi.mock("@/lib/bills/notify", () => ({ sendBillNote }));

vi.stubEnv("BETTER_AUTH_SECRET", "test-secret");
const { GmailAuthError } = await import("./google");
const { scanGmailConnection, sealRefreshToken } = await import("./scan");

const connectedAt = new Date("2026-12-18T09:00:00Z");
const conn = (over: Partial<GmailConnection> = {}): GmailConnection => ({
  id: "c1",
  orgId: "org1",
  userId: "u1",
  email: "owner@gmail.com",
  refreshTokenSealed: sealRefreshToken("1//refresh"),
  status: "active",
  scanFrom: connectedAt,
  lastScanAt: null,
  lastError: null,
  watchExpiresAt: null,
  createdAt: connectedAt,
  updatedAt: connectedAt,
  ...over,
});

const b64 = (s: string) => Buffer.from(s).toString("base64url");
const message = (id: string, receivedAt: Date) => ({
  id,
  internalDate: String(receivedAt.getTime()),
  payload: {
    mimeType: "multipart/mixed",
    headers: [
      { name: "Subject", value: `Invoice ${id}` },
      { name: "From", value: "Acme Supplies <billing@acme.in>" },
    ],
    parts: [
      { mimeType: "text/plain", body: { data: b64("Invoice attached") } },
      {
        mimeType: "application/pdf",
        filename: `${id}.pdf`,
        body: { attachmentId: `a-${id}`, size: 40_000 },
      },
    ],
  },
});

const later = new Date("2026-12-18T10:00:00Z");
let seen: string[] = [];
let invoices: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  dbMock.m.queries = [];
  seen = [];
  invoices = [];
  dbMock.m.resolve = (q) => {
    if (q.op === "select" && q.table === inboundBillEmails) return seen.map((id) => ({ id }));
    if (q.op === "insert" && q.table === inboundBillEmails) {
      return [{ id: (q.values as { id: string }).id }];
    }
    if (q.op === "update" && q.table === inboundBillEmails && q.set && "subject" in q.set) {
      return invoices.length ? [{ id: invoices.shift() }] : [];
    }
    if (q.op === "select" && q.table === whatsappLinks) return [{ phone: "+447700900301" }];
    return [];
  };
  google.refreshGmailAccessToken.mockResolvedValue("access-token");
  google.getGmailMessage.mockImplementation(async (_t: string, id: string) => message(id, later));
  google.getGmailAttachment.mockResolvedValue(Buffer.from("%PDF"));
  processBillEmail.mockResolvedValue(undefined);
  sendBillNote.mockResolvedValue(true);
});

describe("scanGmailConnection", () => {
  it("opens only new bill-like emails, oldest first, and reads them as Gmail finds", async () => {
    google.searchGmail.mockResolvedValue(["m3", "m2", "m1"]);
    seen = ["gmail:c1:m2"];
    invoices = ["gmail:c1:m1"];
    // The search looks back a fixed number of days at most, so pin "now" to
    // the day the inbox was connected or the expected start date drifts.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(later);
    const result = await scanGmailConnection(conn()).finally(() => vi.useRealTimers());

    expect(google.searchGmail.mock.calls[0][1]).toContain(`after:${connectedAt.getTime() / 1000}`);
    expect(processBillEmail.mock.calls.map((c) => c[0].id)).toEqual(["gmail:c1:m1", "gmail:c1:m3"]);
    const first = processBillEmail.mock.calls[0][0];
    expect(first).toMatchObject({
      orgId: "org1",
      source: "gmail",
      forwardedBy: "owner@gmail.com",
      forwarderUserId: "u1",
      subject: "Invoice m1",
      text: "Invoice attached",
      vendor: { email: "billing@acme.in" },
    });
    // The PDF is fetched only when the reader asks for it.
    expect(google.getGmailAttachment).not.toHaveBeenCalled();
    expect(await first.attachments[0].load()).toEqual(Buffer.from("%PDF"));
    expect(google.getGmailAttachment).toHaveBeenCalledWith("access-token", "m1", "a-m1");
    expect(result).toEqual({ checked: 2, found: 1, more: false });
  });

  it("leaves alone an email from before Gmail was connected", async () => {
    google.searchGmail.mockResolvedValue(["m0"]);
    google.getGmailMessage.mockResolvedValue(message("m0", new Date("2026-12-18T08:00:00Z")));
    await scanGmailConnection(conn());
    expect(processBillEmail).not.toHaveBeenCalled();
    const status = dbMock.m.queries.find((q) => q.op === "update" && q.set?.status === "too_old");
    expect(status).toBeDefined();
  });

  it("marks the connection and tells its owner when Google stops accepting it", async () => {
    google.refreshGmailAccessToken.mockRejectedValue(new GmailAuthError("Token has been revoked."));
    await expect(scanGmailConnection(conn())).rejects.toThrow(GmailAuthError);
    const marked = dbMock.m.queries.find(
      (q) => q.op === "update" && q.table === gmailConnections && q.set?.status === "reconnect",
    );
    expect(marked).toBeDefined();
    expect(sendBillNote).toHaveBeenCalledWith(
      "+447700900301",
      expect.stringContaining("Connect Gmail again"),
    );
    expect(google.searchGmail).not.toHaveBeenCalled();
  });

  it("does nothing for a connection that needs connecting again", async () => {
    expect(await scanGmailConnection(conn({ status: "reconnect" }))).toEqual({
      checked: 0,
      found: 0,
      more: false,
    });
    expect(google.refreshGmailAccessToken).not.toHaveBeenCalled();
  });
});
