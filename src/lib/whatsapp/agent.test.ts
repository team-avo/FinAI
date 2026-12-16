import { beforeEach, describe, expect, it, vi } from "vitest";

const runFinAIAgent = vi.hoisted(() => vi.fn());
const buildAgentToolsWhatsApp = vi.hoisted(() => vi.fn());

vi.mock("@/lib/ai/claude", () => ({ runFinAIAgent, fromAiSdkTools: (t: unknown) => t }));
vi.mock("@/lib/ai/tools/whatsapp", () => ({ buildAgentToolsWhatsApp }));

import { isReadableImage, runWhatsAppAgent, toClaudeHistory } from "./agent";

beforeEach(() => {
  vi.clearAllMocks();
  runFinAIAgent.mockResolvedValue({ text: "Done.", refused: false });
  buildAgentToolsWhatsApp.mockReturnValue({ draftZohoInvoice: {} });
});

describe("toClaudeHistory", () => {
  it("starts with the user and drops empty messages", () => {
    expect(
      toClaudeHistory([
        { role: "assistant", content: "Hi, I'm FinAI." },
        { role: "user", content: "Add Acme Labs" },
        { role: "assistant", content: "" },
        { role: "assistant", content: "What's their GSTIN?" },
      ]),
    ).toEqual([
      { role: "user", content: "Add Acme Labs" },
      { role: "assistant", content: "What's their GSTIN?" },
    ]);
  });
});

describe("runWhatsAppAgent", () => {
  it("runs Claude with WhatsApp formatting, the sender's tools and the photo", async () => {
    const reply = await runWhatsAppAgent({
      orgId: "org_acme",
      orgName: "Acme Traders",
      userId: "user_1",
      history: [{ role: "user", content: "Add Acme Labs" }],
      text: "Record this bill",
      image: { mediaType: "image/png", base64: "aGk=" },
      canInvoice: true,
      whatsappTo: "919800000001",
    });

    expect(reply).toBe("Done.");
    expect(buildAgentToolsWhatsApp).toHaveBeenCalledWith("org_acme", {
      whatsappTo: "919800000001",
      userId: "user_1",
      canInvoice: true,
    });
    const { system, messages, tools } = runFinAIAgent.mock.calls[0][0];
    expect(system).toContain("Acme Traders");
    expect(system).not.toContain("AdvertOut");
    expect(system).toContain("Replying on WhatsApp");
    expect(system).toContain("createZohoClient");
    expect(tools).toEqual({ draftZohoInvoice: {} });
    expect(messages).toEqual([
      { role: "user", content: "Add Acme Labs" },
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: "aGk=" } },
          { type: "text", text: "Record this bill" },
        ],
      },
    ]);
  });
});

describe("isReadableImage", () => {
  it("accepts the photo types Claude reads", () => {
    expect(isReadableImage("image/jpeg")).toBe(true);
    expect(isReadableImage("image/heic")).toBe(false);
    expect(isReadableImage("application/pdf")).toBe(false);
  });
});
