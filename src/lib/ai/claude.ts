import Anthropic from "@anthropic-ai/sdk";
import type { Tool as AiSdkTool } from "ai";
import { z } from "zod";

/**
 * FinAI's assistant on Claude, through Anthropic's official SDK.
 *
 * A manual tool loop: ask Claude, run the tools it calls, send the results back,
 * until it answers. Every tool input is checked against the tool's own schema
 * before the tool runs, so a malformed call can never reach Zoho.
 */

export const FINAI_MODEL = "claude-opus-5-5";
const MAX_STEPS = 8;

/** A tool as the agent loop needs it. */
export interface FinAITool {
  description: string;
  inputSchema: z.ZodType;
  execute: (input: unknown) => Promise<unknown>;
}

/**
 * Adapt the existing tool builders (written for the Vercel AI SDK's `tool()`)
 * so they keep one definition each. Their input schemas are zod objects.
 */
export function fromAiSdkTools(tools: Record<string, AiSdkTool>): Record<string, FinAITool> {
  return Object.fromEntries(
    Object.entries(tools).map(([name, t]) => [
      name,
      {
        description: t.description ?? name,
        inputSchema: t.inputSchema as unknown as z.ZodType,
        execute: async (input: unknown) => {
          if (!t.execute) throw new Error(`Tool ${name} can't be run.`);
          return t.execute(input as never, { toolCallId: name, messages: [] });
        },
      },
    ]),
  );
}

export interface AgentReply {
  text: string;
  /** Claude's safety classifiers declined the request, after any fallback. */
  refused: boolean;
}

let client: Anthropic | undefined;
/** Created on first use, so importing this file never needs the API key. */
export function anthropic(): Anthropic {
  client ??= new Anthropic();
  return client;
}

function toResultText(output: unknown): string {
  return typeof output === "string" ? output : JSON.stringify(output);
}

export async function runFinAIAgent(args: {
  system: string;
  messages: Anthropic.Beta.BetaMessageParam[];
  tools: Record<string, FinAITool>;
}): Promise<AgentReply> {
  const apiTools: Anthropic.Beta.BetaTool[] = Object.entries(args.tools).map(([name, t]) => {
    const { $schema: _drop, ...schema } = z.toJSONSchema(t.inputSchema) as Record<string, unknown>;
    return {
      name,
      description: t.description,
      input_schema: schema as Anthropic.Beta.BetaTool.InputSchema,
    };
  });

  // The turn's thinking and tool calls are passed back unchanged within the loop.
  const messages = [...args.messages];
  const texts: string[] = [];

  for (let step = 0; step < MAX_STEPS; step++) {
    const response = await anthropic().beta.messages.create({
      model: FINAI_MODEL,
      max_tokens: 16000,
      system: args.system,
      tools: apiTools,
      messages,
      output_config: { effort: "medium" },
      // If a safety classifier declines, Anthropic re-runs the request on a
      // suitable fallback model instead of stopping.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });

    if (response.stop_reason === "refusal") {
      return { text: "Sorry, I can't help with that request.", refused: true };
    }

    for (const block of response.content) {
      if (block.type === "text" && block.text.trim()) texts.push(block.text.trim());
    }

    if (response.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: response.content });
      continue;
    }
    if (response.stop_reason !== "tool_use") break;

    messages.push({ role: "assistant", content: response.content });

    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const block of response.content) {
      if (block.type !== "tool_use") continue;
      const tool = args.tools[block.name];
      if (!tool) {
        results.push({
          type: "tool_result",
          tool_use_id: block.id,
          is_error: true,
          content: `No tool named ${block.name}.`,
        });
        continue;
      }
      const parsed = tool.inputSchema.safeParse(block.input);
      if (!parsed.success) {
        results.push({
          type: "tool_result",
          tool_use_id: block.id,
          is_error: true,
          content: `Invalid input: ${parsed.error.message}`,
        });
        continue;
      }
      try {
        results.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: toResultText(await tool.execute(parsed.data)),
        });
      } catch (err) {
        console.error(`[finai-agent] ${block.name} failed:`, err);
        results.push({
          type: "tool_result",
          tool_use_id: block.id,
          is_error: true,
          content: `The tool failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
    messages.push({ role: "user", content: results });
  }

  return { text: texts.join("\n\n"), refused: false };
}
