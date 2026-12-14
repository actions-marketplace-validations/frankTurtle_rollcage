import type { LlmClient } from '@adl/shared';
import { llmProvider } from '@adl/shared/escapement';
import type { ModelProvider } from 'escapement';
import { DEFAULT_MAX_OUTPUT_TOKENS } from './config.js';

/** Escapement's ModelProvider port over the repo's shared LlmClient (see `llmProvider`). The run's
 * `budget.maxOutputTokens` sets the reply ceiling. */
export const llmModelProvider = (llm: LlmClient, options: { model?: string } = {}): ModelProvider =>
  llmProvider(llm, { name: 'llm-client', maxTokens: DEFAULT_MAX_OUTPUT_TOKENS, ...options });
