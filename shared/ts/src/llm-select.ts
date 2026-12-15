import { AnthropicLlm } from './anthropic.js';
import { hasLlmCredentials, llmKeyName, resolveLlmSettings } from './config.js';
import type { FetchLike } from './fetch.js';
import type { LlmClient, LlmResponse } from './llm.js';
import { OpenAiCompatibleLlm } from './openai.js';
import { RecordReplayLlm } from './replay.js';

export type LlmMode = 'auto' | 'live' | 'replay' | 'none';

export function parseLlmMode(value: string): LlmMode {
  if (value === 'auto' || value === 'live' || value === 'replay' || value === 'none') return value;
  throw new Error('--llm must be auto, live, replay or none');
}

/** Stands in when no model is configured. Always fails, so the caller uses its deterministic result. */
export class UnavailableLlm implements LlmClient {
  constructor(private readonly why: string) {}
  async complete(): Promise<LlmResponse> {
    throw new Error(this.why);
  }
}

/**
 * The live client the environment asks for (see `resolveLlmSettings`): Anthropic by default, or
 * any OpenAI-compatible endpoint with ROLLCAGE_LLM_PROVIDER=openai. Every live call in the
 * library is built here.
 */
export function createLlm(
  env: Record<string, string | undefined> = process.env,
  fetchImpl: FetchLike = fetch,
): LlmClient {
  const settings = resolveLlmSettings(env);
  if (settings.provider === 'openai') return new OpenAiCompatibleLlm(env, fetchImpl);
  // The Anthropic client reads its own names; pass the resolved ones so the ROLLCAGE_LLM_* aliases work.
  const anthropicEnv = {
    ...env,
    ...(settings.apiKey ? { ANTHROPIC_API_KEY: settings.apiKey } : {}),
    ...(settings.model ? { ANTHROPIC_MODEL: settings.model } : {}),
  };
  return new AnthropicLlm(anthropicEnv, fetchImpl);
}

/**
 * Choose the LLM client.
 * auto: live if model credentials are configured (see `hasLlmCredentials`), otherwise none. Never replay, never network without a key.
 * replay: recorded fixtures only. none: deterministic result only.
 * `fixturesFlag` is the CLI flag named in the error when replay has no fixtures directory.
 */
export function selectLlm(
  mode: LlmMode,
  env: Record<string, string | undefined>,
  fixturesDir?: string,
  fixturesFlag = '--llm-fixtures',
): LlmClient {
  switch (mode) {
    case 'live':
      return createLlm(env);
    case 'replay':
      if (!fixturesDir) throw new Error(`--llm replay requires ${fixturesFlag} <dir>`);
      return new RecordReplayLlm(fixturesDir, 'replay');
    case 'none':
      return new UnavailableLlm('LLM disabled (--llm none)');
    case 'auto':
      return hasLlmCredentials(env)
        ? createLlm(env)
        : new UnavailableLlm(`${llmKeyName(env)} is not set`);
  }
}
