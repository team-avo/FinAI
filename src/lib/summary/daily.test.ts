import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewItem } from "./review";

const sendTextMessage = vi.hoisted(() => vi.fn());
const sendApprovalButtons = vi.hoisted(() => vi.fn());
const sendTemplateMessage = vi.hoisted(() => vi.fn());
vi.mock("@/lib/whatsapp/client", () => ({
  sendTextMessage,
  sendApprovalButtons,
  sendTemplateMessage,
}));
vi.mock("@/lib/db/client", () => ({ db: {} }));

const {
  dayLabel,
  deliverSummary,
  inputLines,
  isDue,
  nothingToReport,
  summaryBody,
  summaryDay,
  summaryTemplate,
} = await import("./daily");

const item = (kind: "invoice" | "bill", name: string | null, total: number) =>
  ({ kind, name, total }) as ReviewItem;

const money = { moneyIn: 124500, moneyOut: 38200, bankBalance: 682140, overdue: 215000 };
const busy = {
  dateLabel: "Mon 21 Dec",
  inputs: [
    "Approve invoice for Kumar Traders, ₹45,000",
    "Approve 3 bills, ₹42,300",
    "Categorise 5 bank transactions",
  ],
  money,
};
const clear = { dateLabel: "Mon 21 Dec", inputs: [], money };

describe("inputLines", () => {
  it("words one item by name and several by count, in order", () => {
    expect(
      inputLines({
        invoices: [item("invoice", "Kumar Traders", 45000)],
        bills: [item("bill", "A", 12400), item("bill", "B", 20000), item("bill", null, 9900)],
        bankToCategorise: 5,
      }),
    ).toEqual(busy.inputs);
    expect(
      inputLines({
        invoices: [item("invoice", "X", 45000), item("invoice", "Y", 45000)],
        bills: [item("bill", "Sharma Stationers", 12400)],
        bankToCategorise: 1,
      }),
    ).toEqual([
      "Approve 2 invoices, ₹90,000",
      "Approve bill from Sharma Stationers, ₹12,400",
      "Categorise 1 bank transaction",
    ]);
    expect(inputLines({ invoices: [], bills: [], bankToCategorise: 0 })).toEqual([]);
  });

  it("never puts a new line in a line, since a template can't hold one", () => {
    const [line] = inputLines({
      invoices: [item("invoice", "Kumar\nTraders", 1)],
      bills: [],
      bankToCategorise: 0,
    });
    expect(line).toBe("Approve invoice for Kumar Traders, ₹1");
  });
});

describe("summaryBody", () => {
  it("puts what needs input first, then the money", () => {
    expect(summaryBody(busy)).toBe(
      [
        "*Needs your input*",
        "1. Approve invoice for Kumar Traders, ₹45,000",
        "2. Approve 3 bills, ₹42,300",
        "3. Categorise 5 bank transactions",
        "",
        "*Money*",
        "In ₹1,24,500 · Out ₹38,200",
        "Bank balance ₹6,82,140",
        "Overdue from clients ₹2,15,000",
        "",
        "Tap Review now to go through them.",
      ].join("\n"),
    );
  });

  it("says when nothing needs input, and when a figure isn't available", () => {
    const body = summaryBody({ ...clear, money: { ...money, bankBalance: null, overdue: null } });
    expect(body.split("\n")[0]).toBe("*Nothing needs your input*");
    expect(body).toContain("Bank balance not available");
    expect(body).toContain("Overdue from clients not available");
    expect(body).toContain("Reply with any question.");
  });
});

describe("summaryTemplate", () => {
  it("picks the template by the number of input lines and fills its variables", () => {
    expect(summaryTemplate(busy, "daily_summary")).toEqual({
      name: "daily_summary_3",
      header: ["Mon 21 Dec"],
      body: [...busy.inputs, "₹1,24,500", "₹38,200", "₹6,82,140", "₹2,15,000"],
      reviewButton: true,
    });
    expect(summaryTemplate({ ...busy, inputs: busy.inputs.slice(0, 1) }, "ds").name).toBe("ds_1");
    expect(summaryTemplate(clear, "daily_summary")).toMatchObject({
      name: "daily_summary_clear",
      body: ["₹1,24,500", "₹38,200", "₹6,82,140", "₹2,15,000"],
      reviewButton: false,
    });
  });
});

describe("timing", () => {
  // 21 Dec 2026, 7:00 pm in India.
  const evening = new Date("2026-12-21T13:30:00Z");

  it("covers yesterday for a morning time, today so far for noon or later", () => {
    expect(summaryDay(evening, "09:30")).toBe("2026-12-20");
    expect(summaryDay(evening, "12:00")).toBe("2026-12-21");
    expect(dayLabel("2026-12-21")).toBe("Mon 21 Dec");
  });

  it("is due once the number's time has passed, once a day, with full access only", () => {
    const link = { canInvoice: true, summaryTime: "19:00", summaryOff: false, summarySentOn: null };
    expect(isDue(link, evening)).toBe(true);
    expect(isDue({ ...link, summaryTime: "19:30" }, evening)).toBe(false);
    expect(isDue({ ...link, summarySentOn: "2026-12-21" }, evening)).toBe(false);
    expect(isDue({ ...link, summarySentOn: "2026-12-20" }, evening)).toBe(true);
    expect(isDue({ ...link, summaryOff: true }, evening)).toBe(false);
    expect(isDue({ ...link, canInvoice: false }, evening)).toBe(false);
    // No time picked: 9:30 am.
    expect(isDue({ ...link, summaryTime: null }, new Date("2026-12-21T03:59:00Z"))).toBe(false);
    expect(isDue({ ...link, summaryTime: null }, new Date("2026-12-21T04:00:00Z"))).toBe(true);
  });

  it("skips a day with nothing to say", () => {
    expect(nothingToReport({ ...clear, money: { ...money, moneyIn: 0, moneyOut: 0 } })).toBe(true);
    expect(nothingToReport(clear)).toBe(false);
    expect(nothingToReport({ ...busy, money: { ...money, moneyIn: 0, moneyOut: 0 } })).toBe(false);
  });
});

describe("deliverSummary", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllEnvs());

  it("sends a normal message with Review now inside the 24-hour window", async () => {
    expect(await deliverSummary("919800000001", busy, { inWindow: true })).toBe("buttons");
    expect(sendApprovalButtons.mock.calls[0][0]).toMatchObject({
      header: "Daily summary · Mon 21 Dec",
      footer: "Reply SETTINGS to change the time or turn it off",
      buttons: [{ id: "summary_review", title: "Review now" }],
    });
    expect(await deliverSummary("919800000001", clear, { inWindow: true })).toBe("text");
    expect(sendTextMessage.mock.calls[0][0].text).toContain("*Daily summary · Mon 21 Dec*");
  });

  it("sends the matching template outside the window, once the templates are set up", async () => {
    expect(await deliverSummary("919800000001", busy, { inWindow: false })).toBe("no_template");
    expect(sendTemplateMessage).not.toHaveBeenCalled();

    vi.stubEnv("WHATSAPP_SUMMARY_TEMPLATE_PREFIX", "daily_summary");
    expect(await deliverSummary("919800000001", busy, { inWindow: false })).toBe("template");
    const sent = sendTemplateMessage.mock.calls[0][0];
    expect(sent.template).toBe("daily_summary_3");
    expect(sent.language).toBe("en");
    expect(sent.components[0]).toEqual({
      type: "header",
      parameters: [{ type: "text", text: "Mon 21 Dec" }],
    });
    expect(sent.components[1].parameters).toHaveLength(7);
    expect(sent.components[2]).toMatchObject({
      sub_type: "quick_reply",
      index: "0",
      parameters: [{ type: "payload", payload: "summary_review" }],
    });

    await deliverSummary("919800000001", clear, { inWindow: false });
    expect(sendTemplateMessage.mock.calls[1][0].template).toBe("daily_summary_clear");
    expect(sendTemplateMessage.mock.calls[1][0].components).toHaveLength(2);
  });
});
