import { resolveLlmSettings, type LlmClient } from '@adl/shared';
import { envModelProvider, llmProvider } from '@adl/shared/escapement';
import type { ModelProvider } from 'escapement';
import { DEFAULT_MAX_OUTPUT_TOKENS } from './config.js';

/** Escapement's ModelProvider port over the repo's shared LlmClient, through the JSON turn protocol
 * (see `llmProvider`). Used with recorded replies. The run's `budget.maxOutputTokens` sets the
 * reply ceiling. */
export const llmModelProvider = (llm: LlmClient): ModelProvider =>
  llmProvider(llm, { name: 'llm-client', maxTokens: DEFAULT_MAX_OUTPUT_TOKENS });

/** The live provider the environment asks for (see `envModelProvider`): the Anthropic Messages API
 * with native tool calls by default, or any OpenAI-compatible endpoint with
 * ROLLCAGE_LLM_PROVIDER=openai. The ledger names the provider. */
export const liveModelProvider = (env: Record<string, string | undefined>): ModelProvider =>
  envModelProvider({
    name: resolveLlmSettings(env).provider,
    maxTokens: DEFAULT_MAX_OUTPUT_TOKENS,
    env,
  });
