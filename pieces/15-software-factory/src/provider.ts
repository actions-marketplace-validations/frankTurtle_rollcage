import type { LlmClient } from '@adl/shared';
import { err, fatal, ok, textProvider, type ModelProvider, type TextModel } from 'escapement';

/**
 * The Claude adapter: Escapement's ModelProvider port over the repo's shared LlmClient (the
 * fetch-based Anthropic client, ADR 0002). Escapement ships no model adapters. The client returns
 * text, so Escapement's JSON turn protocol parses tool calls; a malformed reply becomes a repair
 * turn that counts against the step budget, and a client that throws (including a blocked egress
 * call) fails the run closed.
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
        return err(
          fatal('provider.llm_failed', error instanceof Error ? error.message : String(error)),
        );
      }
    },
  };
  return textProvider(model, { name: 'claude' });
}
