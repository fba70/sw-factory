import type { TurnTokens } from "./usage";

type NanoUsdPerToken = TurnTokens;

const perMTok = (input: number, output: number, cacheRead = input / 10, cacheWrite = input * 1.25): NanoUsdPerToken => ({
  input: Math.round(input * 1_000),
  output: Math.round(output * 1_000),
  cacheRead: Math.round(cacheRead * 1_000),
  cacheWrite: Math.round(cacheWrite * 1_000),
});

/**
 * List prices in USD per million tokens, as AI Gateway's `GET /v1/models` gave them on 2026-12-25; the gateway adds no markup.
 * They are the rates for a prompt below the long-prompt limit: an agent reports a prompt's sum, not each call's size.
 * Codex is held below that limit by its context window (`CODEX_CONTEXT_TOKENS`), and Claude Code reports its own cost.
 */
export const MODEL_PRICES: Readonly<Record<string, NanoUsdPerToken>> = {
  "claude-fable-5-2": perMTok(8, 40, 0.2),
  "claude-fable-5-1": perMTok(10, 50, 0.25),
  "claude-fable-5": perMTok(10, 50),
  "claude-opus-5-6": perMTok(4, 20, 0.2),
  "claude-opus-5-5": perMTok(4, 20, 0.2),
  "claude-opus-5": perMTok(5, 25),
  "claude-opus-4-8": perMTok(5, 25),
  "claude-opus-4-7": perMTok(5, 25),
  "claude-opus-4-6": perMTok(5, 25),
  "claude-sonnet-5-6": perMTok(2, 10, 0.1),
  "claude-sonnet-5-5": perMTok(2, 10, 0.1),
  "claude-sonnet-5": perMTok(2, 10),
  "claude-sonnet-4-6": perMTok(3, 15),
  "claude-haiku-5-5": perMTok(0.1, 0.5),
  "claude-haiku-4-5": perMTok(1, 5),
  "gpt-6.3-astra": perMTok(8, 40, 0.4),
  "gpt-6.2-astra": perMTok(8, 40, 0.4),
  "gpt-6.2-sol": perMTok(2, 10, 0.1),
  "gpt-6.1-terra": perMTok(1, 5, 0.05),
  "gpt-6.1-sol": perMTok(2, 10, 0.1),
  "gpt-6-astra": perMTok(10, 50),
  "gpt-6-sol": perMTok(2, 10),
  "gpt-6-luna": perMTok(0.1, 0.5),
  "gpt-5.6-sol": perMTok(5, 30),
  "gpt-5.6-terra": perMTok(2, 12),
  "gpt-5.6-luna": perMTok(0.2, 1.2),
  "gpt-5.5": perMTok(5, 30, 0.5, 5),
};

/** Where OpenAI's long-prompt price starts. Codex compacts before its window is full, so no call gets there. */
export const CODEX_CONTEXT_TOKENS = 272_000;

/** An agent may name a model with its creator (`openai/gpt-6.2-sol`), a context suffix (`[1m]`) or a snapshot date. */
export function pricedModelOf(model: string): string | null {
  const bare = model
    .replace(/^.*\//, "")
    .replace(/\[.*\]$/, "")
    .replace(/-\d{8}$/, "");
  return Object.hasOwn(MODEL_PRICES, bare) ? bare : null;
}

export interface ModelTokens {
  model: string;
  tokens: TurnTokens;
}

/** Null when a model has no price: a partial sum would read as the whole cost. */
export function modelCostUsd(used: readonly ModelTokens[]): number | null {
  if (used.length === 0) return null;
  let nanoUsd = 0;
  for (const { model, tokens } of used) {
    const priced = pricedModelOf(model);
    if (priced === null) return null;
    const rate = MODEL_PRICES[priced] as NanoUsdPerToken;
    nanoUsd += tokens.input * rate.input + tokens.output * rate.output + tokens.cacheRead * rate.cacheRead + tokens.cacheWrite * rate.cacheWrite;
  }
  return nanoUsd / 1e9;
}
