import {
  correctable,
  err,
  fatal,
  ok,
  textProvider,
  transient,
  type ModelProvider,
  type TextModel,
} from 'escapement';
import type { LlmClient } from './llm.js';

/** Statuses worth another attempt: timeout, rate limit, server errors and overload (529). */
const RETRYABLE_STATUS = /status (408|429|5\d\d)\b/;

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
