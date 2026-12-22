import { matchesAny, parseYamlConfig } from '@adl/shared';
import type { Budget } from 'escapement';
import { z } from 'zod';

/**
 * Paths a factory run can never change without a maintainer's approval, whatever factory.yaml
 * says. They hold the factory's own controls: its workflows, its config, the agent policy and the
 * ownership rules, and the files that tell a secrets scan what to ignore or hide a file's lines
 * from a diff. `approval.requiredFor` adds to this list; it cannot remove from it.
 */
export const ALWAYS_PROTECTED = [
  '.github/**',
  'factory.yaml',
  '.rollcage.json',
  '.claude/**',
  'policy/**',
  'risk-gate.yml',
  '.gitleaks.toml',
  '.gitleaksignore',
  '.gitattributes',
] as const;

export const VERIFY_PIECES = ['01', '04', '05', '06'] as const;

// A bare host name: letters, digits, dots and dashes. No scheme, port, path or wildcard.
const HOST =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

const Label = z.string().regex(/^[\w:.-]{1,50}$/, 'a label is 1 to 50 letters, digits, or : . _ -');

const Check = z
  .object({
    name: z.string().regex(/^[\w .-]{1,60}$/),
    run: z.array(z.string().min(1)).min(1).describe('Program and arguments. Run without a shell.'),
  })
  .strict();

export const FactoryConfigSchema = z
  .object({
    version: z.literal(1),
    intake: z
      .object({
        label: Label.default('factory:ready'),
        approveLabel: Label.default('factory:approve'),
        declineLabel: Label.default('factory:decline'),
      })
      .strict()
      .default({
        label: 'factory:ready',
        approveLabel: 'factory:approve',
        declineLabel: 'factory:decline',
      }),
    model: z
      .object({
        provider: z
          .enum(['anthropic', 'openai'])
          .describe('anthropic, or openai for any OpenAI-compatible Chat Completions endpoint'),
        secret: z
          .string()
          .regex(/^[A-Z][A-Z0-9_]{0,63}$/)
          .default('ANTHROPIC_API_KEY'),
        model: z.string().min(1).optional(),
        baseUrl: z
          .url({ protocol: /^https$/ })
          .optional()
          .describe(
            'OpenAI-compatible base URL (provider openai). Its host must be in sandbox.egressAllow.',
          ),
      })
      .strict()
      .refine((m) => m.provider === 'openai' || m.baseUrl === undefined, {
        message: 'baseUrl is for provider openai',
        path: ['baseUrl'],
      })
      .refine((m) => m.provider === 'anthropic' || m.model !== undefined, {
        message: 'provider openai needs model',
        path: ['model'],
      }),
    budgets: z
      .object({
        maxSteps: z.number().int().min(1).max(200).default(40),
        maxToolCalls: z.number().int().min(1).max(1000).default(120),
        maxTokens: z.number().int().min(1000).max(5_000_000).default(400_000),
        wallClockMinutes: z.number().int().min(1).max(120).default(20),
      })
      .strict(),
    sandbox: z
      .object({
        egressAllow: z
          .array(z.string().regex(HOST, 'a bare host name, no scheme, port or wildcard'))
          .min(1),
      })
      .strict(),
    approval: z
      .object({ requiredFor: z.array(z.string().min(1)).default([]) })
      .strict()
      .default({ requiredFor: [] }),
    checks: z.array(Check).default([]),
    verify: z
      .object({
        pieces: z
          .array(z.enum(VERIFY_PIECES))
          .min(1)
          .default([...VERIFY_PIECES]),
      })
      .strict()
      .default({ pieces: [...VERIFY_PIECES] }),
    receipt: z
      .object({ sign: z.enum(['sigstore-keyless', 'none']).default('sigstore-keyless') })
      .strict()
      .default({ sign: 'sigstore-keyless' }),
  })
  .strict()
  .refine(
    (c) => !c.model.baseUrl || c.sandbox.egressAllow.includes(new URL(c.model.baseUrl).hostname),
    { message: "model.baseUrl's host must be in sandbox.egressAllow", path: ['model', 'baseUrl'] },
  );

export type FactoryConfig = z.infer<typeof FactoryConfigSchema>;

/** Parse factory.yaml. Missing or invalid config throws: the factory fails closed. */
export function loadConfig(yamlText: string | undefined): FactoryConfig {
  if (!yamlText?.trim()) throw new Error('factory.yaml is missing or empty');
  const result = FactoryConfigSchema.safeParse(parseYamlConfig(z.unknown(), yamlText));
  if (!result.success) {
    const problems = result.error.issues.map(
      (i) => `${i.path.join('.') || '(root)'}: ${i.message}`,
    );
    throw new Error(`factory.yaml is invalid:\n  ${problems.join('\n  ')}`);
  }
  return result.data;
}

/** Every path that needs approval: the fixed list plus the repository's own additions. */
export const protectedPaths = (config: FactoryConfig): string[] => [
  ...new Set([...ALWAYS_PROTECTED, ...config.approval.requiredFor]),
];

/** A predicate for "this path needs approval", with the path list built once. */
export function protectedMatcher(config: FactoryConfig): (path: string) => boolean {
  const paths = protectedPaths(config);
  return (path) => matchesAny(path, paths);
}

/** factory.yaml budgets as Escapement budget fields. */
export function toBudget(config: FactoryConfig): Partial<Budget> {
  const b = config.budgets;
  return {
    maxSteps: b.maxSteps,
    maxToolCalls: b.maxToolCalls,
    maxTotalTokens: b.maxTokens,
    maxWallClockMs: b.wallClockMinutes * 60_000,
  };
}

/** JSON Schema for factory.yaml, for editors. Committed as factory.schema.json; a test keeps it current. */
export const jsonSchema = (): unknown => ({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/frankTurtle/rollcage/pieces/15-software-factory/factory.schema.json',
  title: 'Rollcage software factory config (factory.yaml)',
  ...(z.toJSONSchema(FactoryConfigSchema, { io: 'input' }) as Record<string, unknown>),
});
