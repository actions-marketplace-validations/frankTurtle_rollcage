import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { commandOf, deny, evaluate, resolvePath } from './guard.js';
import type { Decision, GuardContext, ToolCall } from './guard.js';
import { parsePatch, patchPaths, PatchParseError } from './patch.js';
import { parseShell, ShellParseError } from './shell.js';

/**
 * Adapters from each coding agent's hook payload to the guard's tool-call shape. The guard knows
 * Claude Code's tools (Bash, Read, Write, Edit, ...); every other agent's tools are mapped onto
 * those, so one set of rules covers all of them.
 */
export const AGENTS = ['claude', 'codex', 'qwen', 'gemini'] as const;
export type Agent = (typeof AGENTS)[number];

export function parseAgent(name: string): Agent {
  const agent = AGENTS.find((a) => a === name);
  if (!agent) throw new Error(`unknown agent ${name}; use ${AGENTS.join(', ')}`);
  return agent;
}

/** A comma list of agents (`claude,codex`), without duplicates. */
export function parseAgents(list: string | undefined): Agent[] {
  const names = (list ?? 'claude')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set(names.map(parseAgent))];
}

/**
 * The agents to check in a repository: `--agent` when given, else the `agents` list the installer
 * recorded in `.rollcage.json` (a protected file), else Claude Code.
 */
export function repoAgents(root: string, flag: string | undefined): Agent[] {
  if (flag !== undefined) return parseAgents(flag);
  const marker = join(root, '.rollcage.json');
  if (!existsSync(marker)) return ['claude'];
  let recorded: unknown;
  try {
    recorded = (JSON.parse(readFileSync(marker, 'utf8')) as { agents?: unknown }).agents;
  } catch {
    throw new Error('.rollcage.json is not valid JSON');
  }
  if (recorded === undefined) return ['claude'];
  if (!Array.isArray(recorded) || !recorded.every((a) => typeof a === 'string')) {
    throw new Error('.rollcage.json "agents" must be a list of agent names');
  }
  return parseAgents(recorded.join(','));
}

export interface HookPayload {
  tool_name: string;
  hook_event_name?: string | undefined;
  turn_id?: unknown;
}

/**
 * Which agent sent a hook payload when `--agent` was not given. Qwen Code and Gemini CLI also set
 * CLAUDE_PROJECT_DIR for compatibility, so their own variables are checked first.
 */
export function detectAgent(payload: HookPayload, env: Record<string, string | undefined>): Agent {
  if (env['QWEN_PROJECT_DIR']) return 'qwen';
  if (
    env['GEMINI_CWD'] ||
    env['GEMINI_SESSION_ID'] ||
    payload.hook_event_name === 'BeforeTool' ||
    payload.hook_event_name === 'AfterTool'
  ) {
    return 'gemini';
  }
  if (payload.turn_id !== undefined || payload.tool_name === 'apply_patch') return 'codex';
  return 'claude';
}

/** Where the agent policy config, hook and audit log live, relative to the project root. */
export const POLICY_HOMES = ['.rollcage', '.claude'] as const;

/**
 * The directory that holds `agent-policy.yml`: `.rollcage` (agent-neutral) or `.claude` (the
 * original location). Exactly one may hold it; with both, the caller must fail closed, because a
 * second file silently shadowing the first is how a weaker policy gets in. With neither, `.claude`
 * (defaults apply).
 */
export function policyHome(projectDir: string): { home: string; conflict: boolean } {
  const found = POLICY_HOMES.filter((h) => existsSync(join(projectDir, h, 'agent-policy.yml')));
  return { home: found[0] ?? '.claude', conflict: found.length > 1 };
}

const PROJECT_DIR_VARS = ['CLAUDE_PROJECT_DIR', 'QWEN_PROJECT_DIR', 'GEMINI_PROJECT_DIR'];

/**
 * The project root. Claude Code, Qwen Code and Gemini CLI say it in an environment variable.
 * Codex does not, and runs hooks in the session's working directory, which may be a subdirectory:
 * walk up to the nearest directory with a policy file, else the nearest git root, else `cwd`.
 */
export function projectDirFor(env: Record<string, string | undefined>, cwd: string): string {
  for (const v of PROJECT_DIR_VARS) {
    const dir = env[v];
    if (dir) return dir;
  }
  const up = (test: (dir: string) => boolean): string | undefined => {
    for (let dir = cwd; ; dir = dirname(dir)) {
      if (test(dir)) return dir;
      if (dirname(dir) === dir) return undefined;
    }
  };
  return (
    up((d) => POLICY_HOMES.some((h) => existsSync(join(d, h, 'agent-policy.yml')))) ??
    up((d) => existsSync(join(d, '.git'))) ??
    cwd
  );
}

// ---------- tool mapping ----------

type Input = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const call = (tool_name: string, tool_input: Input, cwd: string): ToolCall => ({
  tool_name,
  tool_input,
  cwd,
});

/** The result of mapping one agent tool call: guard calls to check, or an outright denial. */
export type Mapped = ToolCall[] | Decision;

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const shellQuote = (w: string): string =>
  /^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`;

/**
 * A shell command given as a string or as an argv array. `["bash", "-lc", "script"]` is the
 * script; any other array is quoted back into one command line.
 */
function shellCommand(raw: unknown): string | undefined {
  if (typeof raw === 'string') return raw;
  if (!Array.isArray(raw) || !raw.every((w): w is string => typeof w === 'string'))
    return undefined;
  const [shell = '', flag = '', script] = raw;
  if (raw.length === 3 && SHELLS.has(shell.replace(/^.*\//, '')) && /^-l?c$/.test(flag)) {
    return script;
  }
  return raw.map(shellQuote).join(' ');
}

/** The working directory a shell tool names (`workdir`, `dir_path`, `directory`), resolved. */
function shellCwd(input: Input, cwd: string, home: string): string {
  const dir = str(input['workdir']) ?? str(input['dir_path']) ?? str(input['directory']);
  return dir ? resolvePath(dir, cwd, home) : cwd;
}

const denyPatch = (why: string): Decision =>
  deny('unparseable', `This patch cannot be analyzed (${why}), so it is blocked.`);

/** One Write check per path a Codex patch touches. A patch the parser rejects is denied. */
function patchCalls(text: unknown, cwd: string): Mapped {
  if (typeof text !== 'string') return denyPatch('no patch text');
  try {
    return patchPaths(parsePatch(text)).map((p) => call('Write', { file_path: p }, cwd));
  } catch (error) {
    return denyPatch(error instanceof PatchParseError ? error.message : 'parse error');
  }
}

/**
 * A Codex shell command, plus the patch of any `apply_patch` it runs (`apply_patch <<'EOF'`),
 * which Codex intercepts and applies itself.
 */
function codexShell(command: string, cwd: string, home: string): Mapped {
  const calls: ToolCall[] = [call('Bash', { command }, cwd)];
  let segments;
  try {
    segments = parseShell(command);
  } catch (error) {
    if (error instanceof ShellParseError) return calls; // the Bash check denies it
    throw error;
  }
  let dir = cwd;
  for (const seg of segments) {
    const { cmd, args } = commandOf(seg.words);
    if (cmd === 'cd') dir = args[0] ? resolvePath(args[0], dir, home) : home;
    if (cmd !== 'apply_patch' && cmd !== 'applypatch') continue;
    const patch = patchCalls(seg.heredoc ?? args[0], dir);
    if (!Array.isArray(patch)) return patch;
    calls.push(...patch);
  }
  return calls;
}

const URL_IN_TEXT = /\bhttps?:\/\/[^\s'"<>`)\]]+/gi;
const isGlob = (s: string): boolean => /[*?[{]/.test(s);

/** Map a tool call of `agent` onto guard calls. Tools with no mapping pass through unchanged. */
export function mapToolCall(agent: Agent, tc: ToolCall, home: string): Mapped {
  const { tool_name: name, tool_input: input, cwd } = tc;
  if (agent === 'claude') return [tc];

  if (agent === 'codex') {
    switch (name) {
      case 'Bash':
      case 'shell':
      case 'local_shell':
      case 'exec_command': {
        const command = shellCommand(input['command'] ?? input['cmd']);
        const dir = shellCwd(input, cwd, home);
        return command === undefined ? [call('Bash', {}, dir)] : codexShell(command, dir, home);
      }
      case 'apply_patch':
        return patchCalls(input['command'] ?? input['patch'] ?? input['input'], cwd);
      case 'view_image':
        return [call('Read', { file_path: input['path'] }, cwd)];
      default:
        return [tc];
    }
  }

  // Qwen Code is a fork of Gemini CLI and shares most tool names; the differences are noted.
  switch (name) {
    case 'run_shell_command':
      return [call('Bash', { command: input['command'] }, shellCwd(input, cwd, home))];
    case 'write_file':
      return [call('Write', { file_path: input['file_path'] }, cwd)];
    case 'edit': // Qwen
    case 'replace': // Gemini
      return [call('Edit', { file_path: input['file_path'] }, cwd)];
    case 'notebook_edit':
      return [call('NotebookEdit', { notebook_path: input['notebook_path'] }, cwd)];
    case 'read_file':
      return [call('Read', { file_path: input['file_path'] ?? input['absolute_path'] }, cwd)];
    case 'grep_search':
    case 'search_file_content': {
      const path = input['path'] ?? input['dir_path'];
      const glob = input['glob'] ?? input['include_pattern'] ?? input['include'];
      return [call('Grep', { path, glob }, cwd)];
    }
    case 'glob':
    case 'list_directory':
      return [call('Glob', { path: input['path'] ?? input['dir_path'] }, cwd)];
    case 'read_many_files': {
      // Each entry is a path or a glob: paths get the secret check, globs the wildcard check.
      const raw = input['include'] ?? input['paths'];
      const entries = Array.isArray(raw)
        ? raw.filter((e): e is string => typeof e === 'string')
        : [];
      return entries.map((e) =>
        isGlob(e) ? call('Grep', { glob: e }, cwd) : call('Read', { file_path: e }, cwd),
      );
    }
    case 'web_fetch': {
      // Qwen passes `url`; Gemini puts the URLs inside `prompt`.
      const url = str(input['url']);
      const urls = url ? [url] : (str(input['prompt'])?.match(URL_IN_TEXT) ?? []);
      return urls.map((u) => call('WebFetch', { url: u }, cwd));
    }
    case 'web_search':
    case 'google_web_search':
      return [call('WebSearch', {}, cwd)];
    case 'tool_call': {
      // Qwen's deferred-tool bridge: check the tool it invokes.
      const inner = str(input['name']);
      const args = input['arguments'];
      if (!inner || typeof args !== 'object' || args === null) return [tc];
      return mapToolCall(agent, call(inner, args as Input, cwd), home);
    }
    default:
      return [tc];
  }
}

/** Decide one agent tool call: every mapped guard call must be allowed. */
export function evaluateAgentCall(agent: Agent, tc: ToolCall, ctx: GuardContext): Decision {
  const mapped = mapToolCall(agent, tc, ctx.home);
  if (!Array.isArray(mapped)) return mapped;
  for (const c of mapped) {
    const decision = evaluate(c, ctx);
    if (!decision.allow) return decision;
  }
  return { allow: true };
}
