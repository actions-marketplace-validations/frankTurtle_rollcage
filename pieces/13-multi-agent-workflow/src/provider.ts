import type { LlmClient } from '@adl/shared';
import { llmProvider } from '@adl/shared/escapement';
import type { ModelProvider } from 'escapement';

/** The reply ceiling when a run sets none (`budget.maxOutputTokens`). The client's own default,
 * 1024, cuts off a turn that writes a whole file. */
export const DEFAULT_MAX_OUTPUT_TOKENS = 4_096;

/** Escapement's ModelProvider port over the repo's shared LlmClient (see `llmProvider`). */
export const llmModelProvider = (llm: LlmClient, options: { model?: string } = {}): ModelProvider =>
  llmProvider(llm, { name: 'llm-client', maxTokens: DEFAULT_MAX_OUTPUT_TOKENS, ...options });
