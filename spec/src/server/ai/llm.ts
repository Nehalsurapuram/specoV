import { AnthropicLLM } from "./anthropic";
import { MockLLM } from "./mock-llm";
import type { LLMClient } from "./types";

export type LLMMode = "mock" | "anthropic";

/**
 * LLM_MODE=mock|anthropic. Defaults to anthropic when ANTHROPIC_API_KEY is set, else mock.
 * The model sits behind the LLMClient interface so it can be swapped freely.
 */
export function resolveLLMMode(): LLMMode {
  const mode = process.env.LLM_MODE;
  if (mode === "mock" || mode === "anthropic") return mode;
  return process.env.ANTHROPIC_API_KEY ? "anthropic" : "mock";
}

let cached: { mode: LLMMode; client: LLMClient } | null = null;

export function getLLM(mode: LLMMode = resolveLLMMode()): LLMClient {
  if (cached?.mode === mode) return cached.client;
  const client = mode === "anthropic" ? new AnthropicLLM() : new MockLLM();
  cached = { mode, client };
  return client;
}
