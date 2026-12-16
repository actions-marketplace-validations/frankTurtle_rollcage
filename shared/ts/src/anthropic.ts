import { anthropicKey, resolveModel } from './config.js';
import type { FetchLike } from './fetch.js';
import type { LlmClient, LlmRequest, LlmResponse } from './llm.js';

const API_URL = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2023-06-01';

/** The API key from the environment, or a named error. Never logged. */
export function requireAnthropicKey(env: Record<string, string | undefined>, who: string): string {
  const key = anthropicKey(env);
  if (!key) throw new Error(`${who}: ANTHROPIC_API_KEY is not set in the environment`);
  return key;
}

/** POST one Messages API request. The caller reads the response; on failure it reports the status
 * only, never the body, so nothing sensitive can leak into logs. */
export function postMessages(options: {
  apiKey: string;
  body: unknown;
  fetchImpl: FetchLike;
  signal?: AbortSignal;
}): Promise<Response> {
  return options.fetchImpl(API_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': options.apiKey,
      'anthropic-version': API_VERSION,
    },
    body: JSON.stringify(options.body),
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

/** The reply's text blocks, joined. */
export const joinTextBlocks = (content: readonly { type?: unknown; text?: unknown }[]): string =>
  content
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('');

/**
 * Live client for the Anthropic Messages API, using fetch (no SDK dependency).
 * The API key is read from the environment only and is never logged.
 * Tests inject `fetchImpl`; nothing in the test suite touches the network.
 */
export class AnthropicLlm implements LlmClient {
  private readonly apiKey: string;

  constructor(
    private readonly env: Record<string, string | undefined> = process.env,
    private readonly fetchImpl: FetchLike = fetch,
  ) {
    this.apiKey = requireAnthropicKey(env, 'AnthropicLlm');
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const model = request.model ?? resolveModel(this.env);
    const body = {
      model,
      max_tokens: request.maxTokens ?? 1024,
      ...(request.system ? { system: request.system } : {}),
      ...(request.effort ? { output_config: { effort: request.effort } } : {}),
      messages: [{ role: 'user', content: request.prompt }],
    };
    const res = await postMessages({ apiKey: this.apiKey, body, fetchImpl: this.fetchImpl });
    if (!res.ok) {
      throw new Error(`AnthropicLlm: API request failed with status ${res.status}`);
    }
    const data = (await res.json()) as {
      content?: { type: string; text?: string }[];
      stop_reason?: string;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const text = joinTextBlocks(data.content ?? []);
    if (!text && data.stop_reason === 'max_tokens') {
      // Thinking can use the whole budget before any text is written; say so instead of
      // handing an empty string to a JSON parser.
      throw new Error(
        'AnthropicLlm: reply cut off at the token limit (max_tokens) before any text',
      );
    }
    return {
      text,
      model,
      ...(data.stop_reason ? { stopReason: data.stop_reason } : {}),
      ...(data.usage
        ? {
            usage: {
              inputTokens: data.usage.input_tokens ?? 0,
              outputTokens: data.usage.output_tokens ?? 0,
            },
          }
        : {}),
    };
  }
}
