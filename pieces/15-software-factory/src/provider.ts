import type { LlmClient } from '@adl/shared';
import {
  err,
  fatal,
  ok,
  textProvider,
  transient,
  type ModelProvider,
  type TextModel,
} from 'escapement';

/** Statuses worth another attempt: timeout, rate limit, server errors and overload (529). */
const RETRYABLE_STATUS = /status (408|429|5\d\d)\b/;

/** A rate limit, an API outage or a dropped connection is transient, so Escapement retries the call
 * with backoff (Budget.maxModelAttempts). Anything else, including a blocked egress call, is fatal. */
const isTransient = (error: unknown): boolean =>
  error instanceof Error && (RETRYABLE_STATUS.test(error.message) || error.name === 'TypeError');

/**
 * The Claude adapter: Escapement's ModelProvider port over the repo's shared LlmClient (the
 * fetch-based Anthropic client, ADR 0002). Escapement ships no model adapters. The client returns
 * text, so Escapement's JSON turn protocol parses tool calls; a malformed reply becomes a repair
 * turn that counts against the step budget. A transient failure is retried; any other throw
 * (including a blocked egress call) fails the run closed.
 */
export function claudeProvider(
  llm: LlmClient,
  options: { model?: string; maxTokens?: number } = {},
): ModelProvider {
  const model: TextModel = {
    name: 'claude',
    async complete({ system, prompt }) {
      try {
        const { text } = await llm.complete({
          system,
          prompt,
          maxTokens: options.maxTokens ?? 8_192,
          ...(options.model ? { model: options.model } : {}),
        });
        return ok({ text });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return err(
          isTransient(error)
            ? transient('provider.llm_unavailable', message)
            : fatal('provider.llm_failed', message),
        );
      }
    },
  };
  return textProvider(model, { name: 'claude' });
}
