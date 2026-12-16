import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const create = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    beta = { messages: { create } };
  },
}));

import { runFinAIAgent } from "./claude";

const execute = vi.fn();
const tools = {
  createZohoClient: {
    description: "Create a client",
    inputSchema: z.object({ name: z.string(), email: z.string().optional() }),
    execute,
  },
};
const ask = () =>
  runFinAIAgent({
    system: "You are FinAI.",
    messages: [{ role: "user", content: "New client Sunrise Dental" }],
    tools,
  });
const toolUse = (input: unknown) => ({
  stop_reason: "tool_use",
  content: [{ type: "tool_use", id: "t1", name: "createZohoClient", input }],
});
const answer = (text: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });

beforeEach(() => {
  vi.resetAllMocks();
});

describe("runFinAIAgent", () => {
  it("asks Claude Opus 5.5 with refusal fallbacks, the tools as JSON schema, medium effort and caching", async () => {
    create.mockResolvedValue(answer("Hi"));
    await ask();
    const req = create.mock.calls[0][0];
    expect(req).toMatchObject({
      model: "claude-opus-5-5",
      output_config: { effort: "medium" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      // The instructions and tools are cached, and so is the conversation.
      system: [{ type: "text", text: "You are FinAI.", cache_control: { type: "ephemeral" } }],
      cache_control: { type: "ephemeral" },
    });
    expect(req.tools[0]).toMatchObject({
      name: "createZohoClient",
      input_schema: { type: "object", required: ["name"] },
    });
    expect(req.tools[0].input_schema.$schema).toBeUndefined();
  });

  it("runs the tool Claude calls, sends the result back, and returns the answer", async () => {
    execute.mockResolvedValue("Created client Sunrise Dental.");
    create
      .mockResolvedValueOnce(toolUse({ name: "Sunrise Dental" }))
      .mockResolvedValueOnce(answer("Done: Sunrise Dental is in Zoho."));
    expect(await ask()).toEqual({ text: "Done: Sunrise Dental is in Zoho.", refused: false });
    expect(execute).toHaveBeenCalledWith({ name: "Sunrise Dental" });
    const second = create.mock.calls[1][0].messages;
    expect(second[1]).toMatchObject({
      role: "assistant",
      content: toolUse({}).content.map((b) => ({ ...b, input: { name: "Sunrise Dental" } })),
    });
    expect(second[2]).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "t1", content: "Created client Sunrise Dental." },
      ],
    });
  });

  it("replies with what Claude says after its last tool call, not its working notes", async () => {
    execute.mockResolvedValue("Created client Sunrise Dental.");
    const withNote = toolUse({ name: "Sunrise Dental" });
    create
      .mockResolvedValueOnce({
        ...withNote,
        content: [
          { type: "text", text: "The user named Sunrise Dental — matches." },
          ...withNote.content,
        ],
      })
      .mockResolvedValueOnce(answer("Done: Sunrise Dental is in Zoho."));
    expect(await ask()).toEqual({ text: "Done: Sunrise Dental is in Zoho.", refused: false });
  });

  it("never runs a tool with input that doesn't match its schema", async () => {
    create
      .mockResolvedValueOnce(toolUse({ email: "x@y.in" }))
      .mockResolvedValueOnce(answer("Which client?"));
    await ask();
    expect(execute).not.toHaveBeenCalled();
    expect(create.mock.calls[1][0].messages[2].content[0]).toMatchObject({ is_error: true });
  });

  it("reports a tool failure to Claude instead of crashing", async () => {
    execute.mockRejectedValue(new Error("Zoho said no"));
    create
      .mockResolvedValueOnce(toolUse({ name: "Sunrise Dental" }))
      .mockResolvedValueOnce(answer("Zoho refused it."));
    expect((await ask()).text).toBe("Zoho refused it.");
    expect(create.mock.calls[1][0].messages[2].content[0]).toMatchObject({
      is_error: true,
      content: "The tool failed: Zoho said no",
    });
  });

  it("says so plainly when the request is refused", async () => {
    create.mockResolvedValue({ stop_reason: "refusal", content: [] });
    expect(await ask()).toEqual({ text: "Sorry, I can't help with that request.", refused: true });
  });
});
