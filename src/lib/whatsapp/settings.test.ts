import { beforeEach, describe, expect, it, vi } from "vitest";

const sendTextMessage = vi.hoisted(() => vi.fn());
const sendApprovalButtons = vi.hoisted(() => vi.fn());
const sendListMessage = vi.hoisted(() => vi.fn());
const logActivity = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({
  role: "owner" as string | null,
  limit: null as number | null,
  link: { summaryTime: null as string | null, summaryOff: false },
  updates: [] as Record<string, unknown>[],
}));

vi.mock("./client", () => ({ sendTextMessage, sendApprovalButtons, sendListMessage }));
vi.mock("@/lib/trpc/routers/activity", () => ({ logActivity }));
vi.mock("@/lib/db/client", async () => {
  const schema = await import("@/lib/db/schema");
  const select = () => {
    let table: unknown;
    const q = {
      from: (t: unknown) => {
        table = t;
        return q;
      },
      where: () => q,
      limit: async () => {
        if (table === schema.memberships) return state.role ? [{ role: state.role }] : [];
        if (table === schema.organizations) return [{ limit: state.limit }];
        if (table === schema.whatsappLinks) return [state.link];
        return [];
      },
    };
    return q;
  };
  const update = () => ({
    set: (v: Record<string, unknown>) => {
      state.updates.push(v);
      return { where: async () => [] };
    },
  });
  return { db: { select, update } };
});

const { applySetting, handleSettings, parseSettingsId, parseSettingsText, settingsText } =
  await import("./settings");

const PHONE = "919800000001";
const sender = { orgId: "org1", userId: "u1", canInvoice: true };

beforeEach(() => {
  vi.clearAllMocks();
  state.role = "owner";
  state.limit = null;
  state.link = { summaryTime: null, summaryOff: false };
  state.updates = [];
  logActivity.mockResolvedValue(undefined);
});

describe("parseSettingsText", () => {
  it.each([
    ["settings", { kind: "show" }],
    ["SETTINGS", { kind: "show" }],
    ["/settings", { kind: "show" }],
    ["my settings", { kind: "show" }],
    ["limit", { kind: "limit_menu" }],
    ["LIMIT 15000", { kind: "limit", limit: 15000 }],
    ["approval limit to 20k", { kind: "limit", limit: 20000 }],
    ["limit all", { kind: "limit", limit: 0 }],
    ["limit 15,00,00,000", { kind: "limit_invalid" }],
    ["summary", { kind: "summary_now" }],
    ["daily summary", { kind: "summary_now" }],
    ["summary time", { kind: "time_menu" }],
    ["SUMMARY 7 pm", { kind: "time", time: "19:00" }],
    ["summary at 9:30am", { kind: "time", time: "09:30" }],
    ["summary time 8pm", { kind: "time", time: "20:00" }],
    ["summary at 25", { kind: "time_invalid" }],
    ["summary off", { kind: "summary_off" }],
    ["SUMMARY ON", { kind: "summary_on" }],
    ["turn off daily summary", { kind: "summary_off" }],
    ["start my summary", { kind: "summary_on" }],
  ])("reads %s", (input, expected) => {
    expect(parseSettingsText(input)).toEqual(expected);
  });

  it("leaves everything else to the AI", () => {
    expect(parseSettingsText("summary of last month's expenses")).toBeNull();
    expect(parseSettingsText("limit on my credit card?")).toBeNull();
    expect(parseSettingsText("what are my settings for GST?")).toBeNull();
    expect(parseSettingsText("yes")).toBeNull();
  });
});

describe("parseSettingsId", () => {
  it("reads tapped buttons and list rows", () => {
    expect(parseSettingsId("set:limit_menu")).toEqual({ kind: "limit_menu" });
    expect(parseSettingsId("set:limit:50000")).toEqual({ kind: "limit", limit: 50000 });
    expect(parseSettingsId("set:limit:0")).toEqual({ kind: "limit", limit: 0 });
    expect(parseSettingsId("set:limit:other")).toEqual({ kind: "limit_other" });
    expect(parseSettingsId("set:time:19:00")).toEqual({ kind: "time", time: "19:00" });
    expect(parseSettingsId("set:time:19:15")).toBeNull();
    expect(parseSettingsId("set:summary_off")).toEqual({ kind: "summary_off" });
    expect(parseSettingsId("bill_approve:1")).toBeNull();
  });
});

describe("settingsText", () => {
  it("shows the limit, the summary time and how to change them", () => {
    const text = settingsText({
      limit: 15000,
      canInvoice: true,
      mayChangeLimit: true,
      summary: { summaryTime: "19:00", summaryOff: false },
    });
    expect(text).toContain("Bills under ₹15,000 are added without asking.");
    expect(text).toContain("Client invoices always wait for your yes.");
    expect(text).toContain("Every day at 7:00 pm.");
    expect(text).toContain("LIMIT 15000 · LIMIT ALL · SUMMARY 7 pm · SUMMARY OFF");
  });

  it("tells a number without full access that summaries go elsewhere", () => {
    const text = settingsText({
      limit: 5000,
      canInvoice: false,
      mayChangeLimit: false,
      summary: { summaryTime: "09:30", summaryOff: false },
    });
    expect(text).toContain("Daily summaries go to numbers with full access.");
    expect(text).not.toContain("LIMIT");
  });
});

describe("changing settings", () => {
  it("lets an owner change the company's limit, and logs it", async () => {
    const reply = await applySetting(
      { ...sender, phone: `+${PHONE}` },
      { kind: "limit", limit: 15000 },
    );
    expect(reply).toContain("Bills under ₹15,000 are now added without asking");
    expect(state.updates[0]).toMatchObject({ approvalLimit: 15000 });
    expect(logActivity.mock.calls[0][0]).toMatchObject({
      action: "settings:approval_limit",
      input: { from: 5000, to: 15000 },
    });
  });

  it("doesn't let a viewer or a number without full access change the limit", async () => {
    state.role = "viewer";
    const viewer = await applySetting(
      { ...sender, phone: `+${PHONE}` },
      { kind: "limit", limit: 0 },
    );
    expect(viewer).toContain("Only an owner or accountant");
    const expenses = await applySetting(
      { ...sender, canInvoice: false, phone: `+${PHONE}` },
      { kind: "limit", limit: 0 },
    );
    expect(expenses).toContain("Only an owner or accountant");
    expect(state.updates).toEqual([]);
  });

  it("sets this number's summary time, and turns it off and on", async () => {
    const phone = `+${PHONE}`;
    expect(await applySetting({ ...sender, phone }, { kind: "time", time: "19:00" })).toBe(
      "Done. Your daily summary will come at 7:00 pm every day.",
    );
    expect(state.updates[0]).toEqual({ summaryOff: false, summaryTime: "19:00" });
    expect(await applySetting({ ...sender, phone }, { kind: "summary_off" })).toContain(
      "I won't send the daily summary",
    );
    expect(await applySetting({ ...sender, phone }, { kind: "summary_on" })).toContain("9:30 am");
  });

  it("shows the settings with buttons to change them", async () => {
    state.limit = 0;
    await handleSettings(sender, PHONE, { kind: "show" });
    const msg = sendApprovalButtons.mock.calls[0][0];
    expect(msg.body).toContain("Every bill waits for your yes");
    expect(msg.buttons.map((b: { title: string }) => b.title)).toEqual([
      "Change limit",
      "Change time",
      "Turn off summary",
    ]);
  });

  it("offers the times as a list of at most ten, marking the current one", async () => {
    state.link = { summaryTime: "19:00", summaryOff: false };
    await handleSettings(sender, PHONE, { kind: "time_menu" });
    const list = sendListMessage.mock.calls[0][0];
    const rows = list.sections.flatMap((s: { rows: unknown[] }) => s.rows);
    expect(rows).toHaveLength(10);
    expect(rows).toContainEqual({
      id: "set:time:19:00",
      title: "7:00 pm",
      description: "Current time",
    });
  });
});
