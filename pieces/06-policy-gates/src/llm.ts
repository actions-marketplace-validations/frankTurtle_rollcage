import { RecordReplayLlm, createLlm as liveLlm, type LlmClient } from '@adl/shared';

/**
 * Recorded responses by default, so nothing reaches the network. `live` opts in to the model the
 * environment configures (Anthropic by default, or ROLLCAGE_LLM_* for an OpenAI-compatible one).
 */
export function createLlm(
  live: boolean,
  env: Record<string, string | undefined>,
  fixtureDir: string,
): LlmClient {
  return live ? liveLlm(env) : new RecordReplayLlm(fixtureDir, 'replay');
}
