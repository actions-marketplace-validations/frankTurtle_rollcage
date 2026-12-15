import { AnthropicLlm } from './anthropic.js';
import { hasLlmCredentials, resolveLlmSettings } from './config.js';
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
  return resolveLlmSettings(env).provider === 'openai'
    ? new OpenAiCompatibleLlm(env, fetchImpl)
    : new AnthropicLlm(env, fetchImpl);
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
      if (hasLlmCredentials(env)) return createLlm(env);
      return new UnavailableLlm(
        resolveLlmSettings(env).provider === 'openai'
          ? 'ROLLCAGE_LLM_API_KEY (or a local ROLLCAGE_LLM_BASE_URL) is not set'
          : 'ANTHROPIC_API_KEY is not set',
      );
  }
}
