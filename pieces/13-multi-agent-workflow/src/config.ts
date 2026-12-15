import { parseYamlConfig } from '@adl/shared';
import { z } from 'zod';

/** Ceiling on one model reply when nothing sets one. The client's own default, 1024 tokens, cuts
 * off a turn that writes a whole file. */
export const DEFAULT_MAX_OUTPUT_TOKENS = 8_192;

export const ConfigSchema = z.object({
  agents_dir: z.string().default('agents'),
  /** Branches a commit may land on without approval. Everything else is shared. */
  agent_branches: z.array(z.string()).default(['agent/*']),
  max_rework_rounds: z.number().int().min(0).default(1),
  max_steps: z.number().int().min(1).default(8),
  /** Ceiling on one model reply, in tokens (Escapement `budget.maxOutputTokens`). */
  max_output_tokens: z.number().int().min(256).default(DEFAULT_MAX_OUTPUT_TOKENS),
});

export type WorkflowConfig = z.infer<typeof ConfigSchema>;

export const loadConfig = (yamlText?: string): WorkflowConfig =>
  parseYamlConfig(ConfigSchema, yamlText);
