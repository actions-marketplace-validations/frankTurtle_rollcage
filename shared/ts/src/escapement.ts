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
  type EscapementError,
  type TextModel,
  type ToolCall,
} from 'escapement';
import { joinTextBlocks, postMessages, requireAnthropicKey } from './anthropic.js';
import { resolveLlmSettings, resolveModel } from './config.js';
import type { FetchLike } from './fetch.js';
import type { LlmClient } from './llm.js';
import { extractJson } from './structured.js';
import { OpenAiCompatibleLlm } from './openai.js';

/** Statuses worth another attempt: timeout, rate limit, server errors and overload (529). */
const isRetryableStatus = (status: number): boolean =>
  status === 408 || status === 429 || status >= 500;

/**
 * Whether a thrown LLM client error is worth retrying: a rate limit, an API outage or a dropped
 * connection (fetch throws `TypeError`). Anything else, including a blocked egress call, is not.
 */
export const isTransientLlmError = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false;
  const status = /status (\d{3})\b/.exec(error.message)?.[1];
  return error.name === 'TypeError' || (status !== undefined && isRetryableStatus(Number(status)));
};

/** A thrown client error as Escapement sees it: transient (retried with backoff) or fatal. */
function providerError(error: unknown): EscapementError {
  const message = error instanceof Error ? error.message : String(error);
  return isTransientLlmError(error)
    ? transient('provider.llm_unavailable', message)
    : fatal('provider.llm_failed', message);
}

export interface LlmProviderOptions {
  /** Provider name in the ledger. */
  name: string;
  /** Model id; the client's own default when omitted. */
  model?: string;
  /** Reply ceiling when the run's `budget.maxOutputTokens` sets none. */
  maxTokens: number;
}

/**
 * Small models bend the JSON turn protocol in two ways a caller can repair without a repair turn:
 * - `say` is an object (a JSON verdict written there directly, not as an escaped string): `say`
 *   becomes that object's JSON text, which is what a caller that parses `say` expects.
 * - `say` is missing or null but `tool_calls` is a non-empty array: `say` becomes `""`.
 * - The reply has neither `say` nor `tool_calls` (a bare final answer, such as a verdict object):
 *   it becomes a final turn whose `say` is its JSON text, which the step's own schema still checks.
 * Anything else is returned unchanged, so the protocol still judges it.
 */
export function normalizeSay(text: string): string {
  let turn: unknown;
  try {
    turn = extractJson(text);
  } catch {
    return text;
  }
  if (!turn || typeof turn !== 'object' || Array.isArray(turn)) return text;
  const record = turn as Record<string, unknown>;
  if (!('say' in record) && !('tool_calls' in record)) {
    return JSON.stringify({ say: JSON.stringify(record), tool_calls: [] });
  }
  const say = record['say'];
  if (say == null) {
    const calls = record['tool_calls'];
    return Array.isArray(calls) && calls.length > 0 ? JSON.stringify({ ...record, say: '' }) : text;
  }
  if (typeof say !== 'object') return text;
  return JSON.stringify({ ...record, say: JSON.stringify(say) });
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
          // The JSON turn protocol: every reply is one JSON object.
          json: true,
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
          text: normalizeSay(text),
          ...(usage
            ? { usage: { promptTokens: usage.inputTokens, completionTokens: usage.outputTokens } }
            : {}),
        });
      } catch (error) {
        return err(providerError(error));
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

const isStopReason = (s: string | undefined): s is StopReason =>
  s === 'end_turn' || s === 'tool_use' || s === 'max_tokens' || s === 'stop_sequence';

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
  const apiKey = requireAnthropicKey(env, 'anthropicProvider');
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
        res = await postMessages({
          apiKey,
          body,
          fetchImpl,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
      } catch (error) {
        return err(providerError(error));
      }
      if (!res.ok) {
        const message = `anthropicProvider: API request failed with status ${res.status}`;
        if (!isRetryableStatus(res.status)) return err(fatal('provider.llm_failed', message));
        const retryAfter = Number(res.headers.get('retry-after'));
        const detail: JsonObject = {
          status: res.status,
          ...(retryAfter > 0 ? { retryAfterMs: retryAfter * 1000 } : {}),
        };
        return err(transient('provider.llm_unavailable', message, detail));
      }
      const data = (await res.json()) as {
        content?: Block[];
        stop_reason?: string;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const content = data.content ?? [];
      const text = joinTextBlocks(content);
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
        stopReason: isStopReason(data.stop_reason)
          ? data.stop_reason
          : toolCalls.length > 0
            ? 'tool_use'
            : 'end_turn',
      });
    },
  };
}

export interface EnvModelProviderOptions {
  /** Provider name in the ledger. Defaults to the provider (`anthropic` or `openai`). */
  name?: string;
  /** Reply ceiling when the run's `budget.maxOutputTokens` sets none. */
  maxTokens: number;
  env?: Record<string, string | undefined>;
  fetchImpl?: FetchLike;
}

/**
 * The live ModelProvider the environment asks for (see `resolveLlmSettings`). Anthropic runs with
 * native tool calls (`anthropicProvider`). An OpenAI-compatible endpoint runs through the JSON turn
 * protocol over `OpenAiCompatibleLlm` (`llmProvider`), which works with any chat model, including
 * local ones without tool-call support.
 */
export function envModelProvider(options: EnvModelProviderOptions): ModelProvider {
  const env = options.env ?? process.env;
  const { provider } = resolveLlmSettings(env);
  const fetchImpl = options.fetchImpl ?? fetch;
  const name = options.name ?? provider;
  return provider === 'openai'
    ? llmProvider(new OpenAiCompatibleLlm(env, fetchImpl), { name, maxTokens: options.maxTokens })
    : anthropicProvider({ name, maxTokens: options.maxTokens, fetchImpl, env });
}
