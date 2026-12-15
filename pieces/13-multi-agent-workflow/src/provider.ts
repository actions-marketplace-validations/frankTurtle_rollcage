import type { LlmClient } from '@adl/shared';
import { anthropicProvider, llmProvider } from '@adl/shared/escapement';
import type { ModelProvider } from 'escapement';
import { DEFAULT_MAX_OUTPUT_TOKENS } from './config.js';

/** Escapement's ModelProvider port over the repo's shared LlmClient, through the JSON turn protocol
 * (see `llmProvider`). Used with recorded replies. The run's `budget.maxOutputTokens` sets the
 * reply ceiling. */
export const llmModelProvider = (llm: LlmClient, options: { model?: string } = {}): ModelProvider =>
  llmProvider(llm, { name: 'llm-client', maxTokens: DEFAULT_MAX_OUTPUT_TOKENS, ...options });

/** The live provider: the Anthropic Messages API with native tool calls (see `anthropicProvider`).
 * The model id comes from `ANTHROPIC_MODEL`. */
export const liveModelProvider = (env: Record<string, string | undefined>): ModelProvider =>
  anthropicProvider({ name: 'anthropic', maxTokens: DEFAULT_MAX_OUTPUT_TOKENS, env });
