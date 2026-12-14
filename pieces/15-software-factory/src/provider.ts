import type { LlmClient } from '@adl/shared';
import { llmProvider } from '@adl/shared/escapement';
import type { ModelProvider } from 'escapement';

/**
 * The Claude adapter: Escapement's ModelProvider port over the repo's shared LlmClient (the
 * fetch-based Anthropic client, ADR 0002). Escapement ships no model adapters. A malformed or
 * cut-off reply becomes a repair turn that counts against the step budget; a transient failure is
 * retried; any other throw (including a blocked egress call) fails the run closed. See
 * `llmProvider`.
 */
export const claudeProvider = (
  llm: LlmClient,
  options: { model?: string; maxTokens?: number } = {},
): ModelProvider =>
  llmProvider(llm, {
    name: 'claude',
    maxTokens: options.maxTokens ?? 8_192,
    ...(options.model ? { model: options.model } : {}),
  });
