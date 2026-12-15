/**
 * The one place the default model id lives.
 * Source: https://platform.claude.com/docs/en/about-claude/models/overview (read 2026-11-24).
 * Override at runtime with the ANTHROPIC_MODEL environment variable.
 */
export const DEFAULT_MODEL = 'claude-sonnet-5-5';

const pick = (env: Record<string, string | undefined>, ...names: string[]): string | undefined => {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return undefined;
};

/** The Anthropic model id: ROLLCAGE_LLM_MODEL, else ANTHROPIC_MODEL, else the repo default. */
export function resolveModel(env: Record<string, string | undefined> = process.env): string {
  return pick(env, 'ROLLCAGE_LLM_MODEL', 'ANTHROPIC_MODEL') ?? DEFAULT_MODEL;
}

/** The Anthropic API key: ROLLCAGE_LLM_API_KEY, else ANTHROPIC_API_KEY. Never logged. */
export const anthropicKey = (env: Record<string, string | undefined>): string | undefined =>
  pick(env, 'ROLLCAGE_LLM_API_KEY', 'ANTHROPIC_API_KEY');

/** Live LLM calls are opt-in. Tests and default demos never set this. */
export function isLiveMode(env: Record<string, string | undefined> = process.env): boolean {
  return env['DEMO_LIVE'] === '1';
}

/** Which wire protocol live model calls use. `openai` is any OpenAI-compatible Chat Completions
 * endpoint: OpenAI, Azure OpenAI, Qwen (Alibaba Model Studio), Gemini, DeepSeek, OpenRouter, or a
 * local Ollama, vLLM or LM Studio server. */
export type LlmProvider = 'anthropic' | 'openai';

export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';

export interface LlmSettings {
  provider: LlmProvider;
  /** Model id. Always set for `anthropic` (repo default); undefined for `openai` until configured. */
  model: string | undefined;
  /** API key. Never logged. Optional for `openai`, where a local server may need none. */
  apiKey: string | undefined;
  /** Chat Completions base URL (without `/chat/completions`). `openai` only. */
  baseUrl: string;
  /** How JSON replies are requested from an OpenAI-compatible endpoint: `object` (JSON mode, the
   * default), `schema` (the reply's JSON Schema, enforced where supported, such as Ollama, vLLM and
   * OpenAI) or `off`. From ROLLCAGE_LLM_JSON_MODE. `openai` only. */
  jsonMode: 'object' | 'schema' | 'off';
}

/**
 * Model settings from the environment. `ROLLCAGE_LLM_*` names work for every provider; the
 * provider's own names (`ANTHROPIC_*`, `OPENAI_*`) are read as fallbacks, so existing setups keep
 * working. The provider defaults to `anthropic`.
 *
 * - ROLLCAGE_LLM_PROVIDER: `anthropic` (default) or `openai`
 * - ROLLCAGE_LLM_API_KEY, else ANTHROPIC_API_KEY / OPENAI_API_KEY
 * - ROLLCAGE_LLM_MODEL, else ANTHROPIC_MODEL / OPENAI_MODEL
 * - ROLLCAGE_LLM_BASE_URL, else OPENAI_BASE_URL, else https://api.openai.com/v1 (`openai` only)
 */
export function resolveLlmSettings(
  env: Record<string, string | undefined> = process.env,
): LlmSettings {
  const raw = pick(env, 'ROLLCAGE_LLM_PROVIDER')?.toLowerCase() ?? 'anthropic';
  if (raw !== 'anthropic' && raw !== 'openai') {
    throw new Error(`ROLLCAGE_LLM_PROVIDER must be anthropic or openai, not "${raw}"`);
  }
  if (raw === 'anthropic') {
    return {
      provider: raw,
      model: resolveModel(env),
      apiKey: anthropicKey(env),
      baseUrl: '',
      jsonMode: 'off',
    };
  }
  return {
    provider: raw,
    model: pick(env, 'ROLLCAGE_LLM_MODEL', 'OPENAI_MODEL'),
    apiKey: pick(env, 'ROLLCAGE_LLM_API_KEY', 'OPENAI_API_KEY'),
    baseUrl: trimTrailingSlashes(
      pick(env, 'ROLLCAGE_LLM_BASE_URL', 'OPENAI_BASE_URL') ?? DEFAULT_OPENAI_BASE_URL,
    ),
    jsonMode: jsonModeOf(pick(env, 'ROLLCAGE_LLM_JSON_MODE')),
  };
}

function jsonModeOf(raw: string | undefined): LlmSettings['jsonMode'] {
  const mode = raw?.toLowerCase() ?? 'object';
  if (mode !== 'object' && mode !== 'schema' && mode !== 'off') {
    throw new Error(`ROLLCAGE_LLM_JSON_MODE must be object, schema or off, not "${mode}"`);
  }
  return mode;
}

/** `url` without trailing slashes. A loop, because `/\/+$/` backtracks on long runs of `/`. */
function trimTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end--;
  return url.slice(0, end);
}

/** True when live model calls are configured: a key, or (OpenAI-compatible) a non-default base
 * URL such as a local Ollama server that takes no key. */
export function hasLlmCredentials(env: Record<string, string | undefined> = process.env): boolean {
  const s = resolveLlmSettings(env);
  return Boolean(s.apiKey) || (s.provider === 'openai' && s.baseUrl !== DEFAULT_OPENAI_BASE_URL);
}
