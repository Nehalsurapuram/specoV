import { AnthropicLLM } from "./anthropic";
import { MockLLM } from "./mock-llm";
import type { LLMClient } from "./types";

export type LLMMode = "mock" | "anthropic";

/**
 * LLM_MODE=mock|anthropic. Defaults to anthropic when ANTHROPIC_API_KEY is set, else mock.
 * The model sits behind the LLMClient interface so it is swappable.
 */
export function resolveLLMMode(): LLMMode {
  const mode = process.env.LLM_MODE;
  if (mode === "mock" || mode === "anthropic") return mode;
  return process.env.ANTHROPIC_API_KEY ? "anthropic" : "mock";
}

const cache = new Map<LLMMode, LLMClient>();

export function getLLM(mode: LLMMode = resolveLLMMode()): LLMClient {
  let client = cache.get(mode);
  if (!client) {
    client = mode === "anthropic" ? new AnthropicLLM() : new MockLLM();
    cache.set(mode, client);
  }
  return client;
}
