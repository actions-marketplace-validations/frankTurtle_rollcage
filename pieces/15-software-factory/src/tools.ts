import type { CommandResult } from '@adl/shared';
import {
  correctable,
  createRegistry,
  defineTool,
  err,
  ok,
  type JsonValue,
  type ObjectSchema,
  type ToolRegistry,
} from 'escapement';
import type { FactoryConfig } from './config.js';
import { protectedMatcher, protectedPaths } from './config.js';
import type { Workspace } from './workspace.js';

/** Runs one configured check: program and arguments, no shell, in the repository root. */
export type CheckRunner = (argv: readonly string[]) => Promise<CommandResult>;

export interface ToolDeps {
  config: FactoryConfig;
  workspace: Workspace;
  runCheck: CheckRunner;
}

/** Tools that write. The rest are read-only. */
export const WRITE_TOOLS = ['write_file', 'write_protected_file'] as const;
export const GATED_TOOL = 'write_protected_file';

const MAX_OUTPUT = 4_000;
const tail = (text: string) => (text.length > MAX_OUTPUT ? `...${text.slice(-MAX_OUTPUT)}` : text);

const str = (description: string) => ({ type: 'string' as const, description });
const empty = { type: 'object', properties: {} } as const satisfies ObjectSchema;
const pathArg = str('Repository-relative path, for example src/app.ts');

function guarded(fn: () => JsonValue) {
  try {
    return ok(fn());
  } catch (e) {
    return err(correctable('tool.rejected', e instanceof Error ? e.message : String(e)));
  }
}

/**
 * The factory's tool set. Least privilege by construction: no shell, no network, no git, no delete.
 * Writes to protected paths go through a separate tool that Escapement gates with
 * `requiresApproval`, so the run suspends before the write and a maintainer decides.
 */
export function buildTools({ config, workspace, runCheck }: ToolDeps): ToolRegistry {
  const guardedPaths = protectedPaths(config);
  const isProtected = protectedMatcher(config);
  const writeSchema = {
    type: 'object',
    properties: { path: pathArg, content: str('The full new content of the file') },
    required: ['path', 'content'],
  } as const satisfies ObjectSchema;

  return createRegistry([
    defineTool({
      name: 'read_file',
      description: 'Read one file.',
      schema: { type: 'object', properties: { path: pathArg }, required: ['path'] },
      handler: (a) => guarded(() => workspace.read(a.path)),
      readOnly: true,
    }),
    defineTool({
      name: 'list_files',
      description: 'List every file path in the repository.',
      schema: empty,
      handler: () => guarded(() => workspace.list()),
      readOnly: true,
    }),
    defineTool({
      name: 'search_files',
      description: 'List files whose content contains the query text.',
      schema: { type: 'object', properties: { query: str('Text to find') }, required: ['query'] },
      handler: (a) => guarded(() => workspace.search(a.query)),
      readOnly: true,
    }),
    defineTool({
      name: 'show_diff',
      description: 'Show the unified diff of every change made so far in this run.',
      schema: empty,
      handler: () => guarded(() => workspace.diff() || '(no changes yet)'),
      readOnly: true,
    }),
    defineTool({
      name: 'write_file',
      description: `Create or replace one file. Paths matching ${guardedPaths.join(', ')} are refused here; use write_protected_file for those.`,
      schema: writeSchema,
      handler: (a) =>
        guarded(() => {
          if (isProtected(a.path)) {
            throw new Error(
              `${a.path} is a protected path. If the change truly needs it, call write_protected_file with the same arguments and a reason; a maintainer must approve it.`,
            );
          }
          workspace.write(a.path, a.content);
          return `wrote ${a.path}`;
        }),
    }),
    defineTool({
      name: GATED_TOOL,
      description:
        'Create or replace one protected file. The run stops until a maintainer approves or declines this exact call.',
      schema: {
        type: 'object',
        properties: {
          ...writeSchema.properties,
          reason: str('Why the change needs this protected file'),
        },
        required: [...writeSchema.required, 'reason'],
      },
      handler: (a) =>
        guarded(() => {
          if (!isProtected(a.path)) throw new Error(`${a.path} is not protected; use write_file`);
          workspace.write(a.path, a.content);
          return `wrote ${a.path} (approved)`;
        }),
      requiresApproval: true,
    }),
    defineTool({
      name: 'run_checks',
      description: `Run the repository's configured checks (${config.checks.map((c) => c.name).join(', ') || 'none configured'}) and return each result.`,
      schema: empty,
      handler: async () => {
        const results: JsonValue[] = [];
        for (const check of config.checks) {
          const r = await runCheck(check.run);
          results.push({
            name: check.name,
            passed: r.code === 0,
            output: tail(`${r.stdout}${r.stderr}${r.error ? `\n${r.error}` : ''}`),
          });
        }
        return ok(results);
      },
    }),
  ]);
}
