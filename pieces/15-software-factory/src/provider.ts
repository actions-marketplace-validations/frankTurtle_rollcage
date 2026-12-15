import type { LlmClient } from '@adl/shared';
import { llmProvider } from '@adl/shared/escapement';
import type { ModelProvider } from 'escapement';

/**
 * The model adapter: Escapement's ModelProvider port over the repo's shared LlmClient (Anthropic,
 * or any OpenAI-compatible endpoint, ADR 0018). Escapement ships no model adapters. A malformed or
 * cut-off reply becomes a repair turn that counts against the step budget; a transient failure is
 * retried; any other throw (including a blocked egress call) fails the run closed. See
 * `llmProvider`. `name` is the provider name in the ledger.
 */
export const modelProvider = (
  llm: LlmClient,
  name: string,
  options: { model?: string; maxTokens?: number } = {},
): ModelProvider => llmProvider(llm, { name, maxTokens: 8_192, ...options });

/** The adapter with the ledger name `claude`. */
export const claudeProvider = (
  llm: LlmClient,
  options: { model?: string; maxTokens?: number } = {},
): ModelProvider => modelProvider(llm, 'claude', options);
