import {
  assistant,
  correctable,
  err,
  fatal,
  ok,
  textProvider,
  transient,
  type JsonObject,
  type JsonValue,
  type Message,
  type ModelProvider,
  type StopReason,
  type TextModel,
  type ToolCall,
} from 'escapement';
import { ANTHROPIC_API_URL, ANTHROPIC_API_VERSION } from './anthropic.js';
import { resolveModel } from './config.js';
import type { FetchLike } from './fetch.js';
import type { LlmClient } from './llm.js';

/** Statuses worth another attempt: timeout, rate limit, server errors and overload (529). */
const RETRYABLE_STATUS = /status (408|429|5\d\d)\b/;
const isRetryableStatus = (status: number): boolean =>
  status === 408 || status === 429 || status >= 500;

/**
 * Whether a thrown LLM client error is worth retrying: a rate limit, an API outage or a dropped
 * connection (fetch throws `TypeError`). Anything else, including a blocked egress call, is not.
 */
export const isTransientLlmError = (error: unknown): boolean =>
  error instanceof Error && (RETRYABLE_STATUS.test(error.message) || error.name === 'TypeError');

export interface LlmProviderOptions {
  /** Provider name in the ledger. */
  name: string;
  /** Model id; the client's own default when omitted. */
  model?: string;
  /** Reply ceiling when the run's `budget.maxOutputTokens` sets none. */
  maxTokens: number;
}

/**
 * Escapement's ModelProvider port over the repo's shared LlmClient. The client returns text, so
 * Escapement's JSON turn protocol (`textProvider`) parses tool calls, and a malformed reply becomes
 * a repair turn that counts against the step budget.
 *
 * - The run's `budget.maxOutputTokens` (Escapement 0.4.0) is sent as the client's `maxTokens`.
 * - A reply the API cut off at that ceiling becomes a repair turn that says so, instead of a
 *   "did not parse" the model cannot act on.
 * - A rate limit, outage or dropped connection is transient, so Escapement retries it with backoff.
 *   Any other throw, including a blocked egress call, fails the run closed.
 * - Token usage the API reports is passed on, so the ledger counts real tokens, not chars / 4.
 */
export function llmProvider(llm: LlmClient, options: LlmProviderOptions): ModelProvider {
  const model: TextModel = {
    name: options.name,
    async complete({ system, prompt, maxOutputTokens = options.maxTokens }) {
      try {
        const { text, stopReason, usage } = await llm.complete({
          system,
          prompt,
          maxTokens: maxOutputTokens,
          ...(options.model ? { model: options.model } : {}),
        });
        if (stopReason === 'max_tokens') {
          return err(
            // Escapement's own code and advice for a cut-off reply. Its reducer would say this
            // itself, but textProvider parses the reply before it reads the stop reason.
            correctable(
              'model.truncated',
              `Your reply was cut off at the ${maxOutputTokens}-token output limit before it ` +
                'finished. Reply again, more concisely; if you were calling tools, make fewer or ' +
                'smaller calls.',
            ),
          );
        }
        return ok({
          text,
          ...(usage
            ? { usage: { promptTokens: usage.inputTokens, completionTokens: usage.outputTokens } }
            : {}),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return err(
          isTransientLlmError(error)
            ? transient('provider.llm_unavailable', message)
            : fatal('provider.llm_failed', message),
        );
      }
    },
  };
  return textProvider(model, { name: options.name });
}

type Block = Record<string, JsonValue>;
type ApiMessage = { role: 'user' | 'assistant'; content: Block[] };

/** Messages API content for one Escapement message. An assistant turn the API sent with thinking
 * goes back exactly as it came (`providerData`, ADR-0026); the API requires that for tool use. */
function blocksOf(message: Exclude<Message, { role: 'system' }>): Block[] {
  switch (message.role) {
    case 'user':
      return [{ type: 'text', text: message.content }];
    case 'tool':
      return [
        {
          type: 'tool_result',
          tool_use_id: message.callId,
          // The API refuses an empty text block, and a tool may return nothing.
          content: message.content || '(no output)',
          is_error: message.isError,
        },
      ];
    case 'assistant': {
      if (Array.isArray(message.providerData)) return message.providerData as Block[];
      const text: Block[] = message.content ? [{ type: 'text', text: message.content }] : [];
      const calls: Block[] = (message.toolCalls ?? []).map((c) => ({
        type: 'tool_use',
        id: c.id,
        name: c.name,
        input: c.args,
      }));
      return [...text, ...calls];
    }
  }
}

/** The transcript as Messages API turns, with consecutive same-role messages joined. */
function toApiMessages(messages: readonly Message[]): ApiMessage[] {
  const out: ApiMessage[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const last = out.at(-1);
    if (last?.role === role) last.content.push(...blocksOf(m));
    else out.push({ role, content: blocksOf(m) });
  }
  return out;
}

const STOP_REASONS: Record<string, StopReason> = {
  end_turn: 'end_turn',
  tool_use: 'tool_use',
  max_tokens: 'max_tokens',
  stop_sequence: 'stop_sequence',
};

export interface AnthropicProviderOptions {
  /** Provider name in the ledger. */
  name: string;
  /** Model id; `ANTHROPIC_MODEL` or the repo default when omitted. */
  model?: string;
  /** Reply ceiling when the run's `budget.maxOutputTokens` sets none. */
  maxTokens: number;
  env?: Record<string, string | undefined>;
  fetchImpl?: FetchLike;
}

/**
 * Escapement's ModelProvider port over the Anthropic Messages API with native tool use, via fetch
 * (no SDK). The model calls tools as `tool_use` blocks, so there is no JSON text format to break,
 * and a reply cut off at the ceiling reaches Escapement as `max_tokens`, which its reducer turns
 * into a repair. Thinking blocks travel in `providerData`. A 408, 429 or 5xx, or a dropped
 * connection, is transient (with the API's `retry-after` as the floor); anything else is fatal.
 * The API key is read from the environment only and is never logged; an error carries the status
 * only, never the response body.
 */
export function anthropicProvider(options: AnthropicProviderOptions): ModelProvider {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiKey = env['ANTHROPIC_API_KEY'];
  if (!apiKey)
    throw new Error('anthropicProvider: ANTHROPIC_API_KEY is not set in the environment');
  const model = options.model ?? resolveModel(env);

  return {
    name: options.name,
    async generate(request, ctx) {
      const system = request.messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .join('\n\n');
      const body = {
        model,
        max_tokens: request.maxOutputTokens ?? options.maxTokens,
        ...(system ? { system } : {}),
        ...(request.tools.length > 0
          ? {
              tools: request.tools.map((t) => ({
                name: t.name,
                description: t.description,
                input_schema: t.schema,
              })),
            }
          : {}),
        messages: toApiMessages(request.messages),
      };
      let res: Response;
      try {
        res = await fetchImpl(ANTHROPIC_API_URL, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': ANTHROPIC_API_VERSION,
          },
          body: JSON.stringify(body),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return err(
          isTransientLlmError(error)
            ? transient('provider.llm_unavailable', message)
            : fatal('provider.llm_failed', message),
        );
      }
      if (!res.ok) {
        const message = `anthropicProvider: API request failed with status ${res.status}`;
        if (!isRetryableStatus(res.status)) return err(fatal('provider.llm_failed', message));
        const retryAfter = Number(res.headers.get('retry-after'));
        const detail: JsonObject =
          retryAfter > 0
            ? { status: res.status, retryAfterMs: retryAfter * 1000 }
            : { status: res.status };
        return err(transient('provider.llm_unavailable', message, detail));
      }
      const data = (await res.json()) as {
        content?: Block[];
        stop_reason?: string;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const content = data.content ?? [];
      const text = content
        .filter((b) => b['type'] === 'text' && typeof b['text'] === 'string')
        .map((b) => b['text'] as string)
        .join('');
      const toolCalls: ToolCall[] = content
        .filter((b) => b['type'] === 'tool_use')
        .map((b) => ({
          id: String(b['id']),
          name: String(b['name']),
          args: (b['input'] ?? {}) as JsonObject,
        }));
      const thinking = content.some(
        (b) => b['type'] === 'thinking' || b['type'] === 'redacted_thinking',
      );
      return ok({
        message: assistant(text, toolCalls, thinking ? content : undefined),
        usage: {
          promptTokens: data.usage?.input_tokens ?? 0,
          completionTokens: data.usage?.output_tokens ?? 0,
        },
        stopReason:
          STOP_REASONS[data.stop_reason ?? ''] ?? (toolCalls.length > 0 ? 'tool_use' : 'end_turn'),
      });
    },
  };
}
