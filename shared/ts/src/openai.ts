import { resolveLlmSettings } from './config.js';
import type { FetchLike } from './fetch.js';
import type { LlmClient, LlmEffort, LlmRequest, LlmResponse } from './llm.js';

/** OpenAI's `reasoning_effort` has three levels; the deeper repo levels map to its highest. */
const REASONING_EFFORT: Record<LlmEffort, 'low' | 'medium' | 'high'> = {
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'high',
  max: 'high',
};

/** OpenAI's own API takes `max_completion_tokens` and `reasoning_effort`; compatible servers
 * (Qwen, Gemini, Ollama, vLLM) take `max_tokens` and may refuse fields they do not know. */
const isOpenAiHost = (baseUrl: string): boolean => {
  try {
    return new URL(baseUrl).hostname === 'api.openai.com';
  } catch {
    return false;
  }
};

/**
 * Live client for any OpenAI-compatible Chat Completions endpoint, using fetch (no SDK), so one
 * client covers OpenAI, Azure OpenAI, Qwen, Gemini, DeepSeek, OpenRouter and local Ollama or vLLM.
 * Settings come from `resolveLlmSettings` (ROLLCAGE_LLM_*). The key is never logged, and a failed
 * call reports the status only, never the response body. A reply cut off at the token limit is
 * reported as `max_tokens`, the same stop reason the Anthropic client uses.
 */
export class OpenAiCompatibleLlm implements LlmClient {
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly defaultModel: string;
  private readonly openAiHost: boolean;
  private readonly jsonMode: 'object' | 'schema' | 'off';

  constructor(
    env: Record<string, string | undefined> = process.env,
    private readonly fetchImpl: FetchLike = fetch,
  ) {
    const settings = resolveLlmSettings({ ...env, ROLLCAGE_LLM_PROVIDER: 'openai' });
    if (!settings.model) {
      throw new Error(
        'OpenAiCompatibleLlm: set ROLLCAGE_LLM_MODEL (or OPENAI_MODEL) to the model id to call',
      );
    }
    this.baseUrl = settings.baseUrl;
    this.apiKey = settings.apiKey;
    this.defaultModel = settings.model;
    this.openAiHost = isOpenAiHost(settings.baseUrl);
    this.jsonMode = settings.jsonMode;
  }

  /** JSON mode, or the reply's schema in `schema` mode (non-strict, so any JSON Schema works). */
  private responseFormat(request: LlmRequest): { response_format?: unknown } {
    if (!request.json || this.jsonMode === 'off') return {};
    if (this.jsonMode === 'schema' && request.jsonSchema) {
      return {
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'reply', schema: request.jsonSchema, strict: false },
        },
      };
    }
    return { response_format: { type: 'json_object' } };
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const model = request.model ?? this.defaultModel;
    const maxTokens = request.maxTokens ?? 1024;
    const body = {
      model,
      ...(this.openAiHost ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
      ...(this.openAiHost && request.effort
        ? { reasoning_effort: REASONING_EFFORT[request.effort] }
        : {}),
      ...this.responseFormat(request),
      messages: [
        ...(request.system ? [{ role: 'system', content: request.system }] : []),
        { role: 'user', content: request.prompt },
      ],
    };
    const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`OpenAiCompatibleLlm: API request failed with status ${res.status}`);
    }
    const data = (await res.json()) as {
      choices?: { message?: { content?: unknown }; finish_reason?: string }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const choice = data.choices?.[0];
    const content = choice?.message?.content;
    const text = typeof content === 'string' ? content : '';
    const stopReason = choice?.finish_reason === 'length' ? 'max_tokens' : choice?.finish_reason;
    if (!text && stopReason === 'max_tokens') {
      throw new Error(
        'OpenAiCompatibleLlm: reply cut off at the token limit (max_tokens) before any text',
      );
    }
    return {
      text,
      model,
      ...(stopReason ? { stopReason } : {}),
      ...(data.usage
        ? {
            usage: {
              inputTokens: data.usage.prompt_tokens ?? 0,
              outputTokens: data.usage.completion_tokens ?? 0,
            },
          }
        : {}),
    };
  }
}
