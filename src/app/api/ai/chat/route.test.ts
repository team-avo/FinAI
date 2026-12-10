import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
const resolvePrimaryOrg = vi.hoisted(() => vi.fn());
const runFinAIAgent = vi.hoisted(() => vi.fn());
const buildDraftZohoInvoice = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth", () => ({ auth: { api: { getSession } } }));
vi.mock("@/lib/auth/resolve-org", () => ({ resolvePrimaryOrg }));
vi.mock("@/lib/auth/provision", () => ({ provisionOrgForUser: async () => "org_new" }));
vi.mock("@/lib/ai/tools/zoho-invoice", () => ({ buildDraftZohoInvoice }));
vi.mock("@/lib/ai/tools/zoho-client", () => ({ buildCreateZohoClient: () => ({}) }));
vi.mock("@/lib/ai/claude", () => ({ runFinAIAgent, fromAiSdkTools: (t: unknown) => t }));

import { POST } from "./route";

const send = () =>
  POST(
    new Request("http://localhost/api/ai/chat", {
      method: "POST",
      body: JSON.stringify({
        messages: [{ id: "1", role: "user", parts: [{ type: "text", text: "Invoice Alpha" }] }],
      }),
    }),
  );

beforeEach(() => {
  vi.resetAllMocks();
  getSession.mockResolvedValue({ user: { id: "u1" } });
  runFinAIAgent.mockResolvedValue({ text: "Drafted INV-1.", refused: false });
});

describe("POST /api/ai/chat", () => {
  it("refuses a read-only reviewer before the model or the draft tool is set up", async () => {
    resolvePrimaryOrg.mockResolvedValue({ orgId: "org1", role: "viewer" });
    const res = await send();
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/read-only \(reviewer\) access/);
    expect(runFinAIAgent).not.toHaveBeenCalled();
    expect(buildDraftZohoInvoice).not.toHaveBeenCalled();
  });

  it.each(["owner", "accountant"])("lets an %s draft in their own org", async (role) => {
    resolvePrimaryOrg.mockResolvedValue({ orgId: "org1", role });
    const res = await send();
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Drafted INV-1.");
    expect(runFinAIAgent.mock.calls[0][0].messages).toEqual([
      { role: "user", content: "Invoice Alpha" },
    ]);
    expect(buildDraftZohoInvoice).toHaveBeenCalledWith({ orgId: "org1", userId: "u1" });
  });

  it("treats a new sign-up as owner of the org it is given", async () => {
    resolvePrimaryOrg.mockResolvedValue(null);
    expect((await send()).status).toBe(200);
    expect(buildDraftZohoInvoice).toHaveBeenCalledWith({ orgId: "org_new", userId: "u1" });
  });

  it("refuses a signed-out request", async () => {
    getSession.mockResolvedValue(null);
    expect((await send()).status).toBe(401);
    expect(runFinAIAgent).not.toHaveBeenCalled();
  });
});
