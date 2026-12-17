import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { policyHome } from './agents.js';
import type { Agent } from './agents.js';

export interface Finding {
  id: string;
  message: string;
}

/** Text that must appear in a hook command, so an unrelated command does not count. */
const HOOK_MARKER = 'agent-policy';

export interface CheckOptions {
  policyPath?: string;
  /** The agents whose hook settings to check (default: Claude Code only). */
  agents?: Agent[];
}

interface HookEntry {
  command?: unknown;
  onFailure?: unknown;
  enabled?: unknown;
  name?: unknown;
}
interface HookGroup {
  matcher?: unknown;
  hooks?: HookEntry[];
}
type Settings = Record<string, unknown> & { hooks?: Record<string, unknown> };

/** A matcher that selects every tool: `*`, `.*`, empty or absent. */
const matchesAllTools = (g: HookGroup): boolean =>
  g.matcher === undefined || g.matcher === '' || g.matcher === '*' || g.matcher === '.*';

const ourHook = (h: HookEntry): boolean =>
  typeof h.command === 'string' && h.command.includes(HOOK_MARKER) && h.enabled !== false;

/**
 * True if a hook group runs the agent-policy hook; with `strict`, the group must also match every
 * tool, and with `block`, the hook must block when it fails.
 */
const hasHook = (groups: unknown, strict = false, block = false): boolean =>
  Array.isArray(groups) &&
  (groups as HookGroup[]).some(
    (g) =>
      (!strict || matchesAllTools(g)) &&
      g.hooks?.some((h) => ourHook(h) && (!block || h.onFailure === 'block')),
  );

/** Every supported agent names its session-start event the same. */
export const START_EVENT = 'SessionStart';

/** How one agent wires its hooks. */
interface HookSpec {
  /** Settings file, relative to the root. */
  file: string;
  pre: string;
  post: string;
  /** The agent supports `onFailure: "block"`, so a crashing hook can stop the call. */
  onFailure: boolean;
  /** Prefix for finding ids; Claude Code keeps the original unprefixed ids. */
  prefix: string;
}

const SPECS: Record<Agent, HookSpec> = {
  claude: {
    file: '.claude/settings.json',
    pre: 'PreToolUse',
    post: 'PostToolUse',
    onFailure: true,
    prefix: '',
  },
  codex: {
    file: '.codex/hooks.json',
    pre: 'PreToolUse',
    post: 'PostToolUse',
    onFailure: false,
    prefix: 'codex-',
  },
  qwen: {
    file: '.qwen/settings.json',
    pre: 'PreToolUse',
    post: 'PostToolUse',
    onFailure: true,
    prefix: 'qwen-',
  },
  gemini: {
    file: '.gemini/settings.json',
    pre: 'BeforeTool',
    post: 'AfterTool',
    onFailure: false,
    prefix: 'gemini-',
  },
};

/** The settings file each agent reads hooks from, relative to the repository root. */
export const settingsFile = (agent: Agent): string => SPECS[agent].file;

/** The pre-tool hook event name each agent uses. */
export const preEvent = (agent: Agent): string => SPECS[agent].pre;

function readSettings(root: string, spec: HookSpec, findings: Finding[]): Settings | undefined {
  const path = join(root, spec.file);
  if (!existsSync(path)) {
    findings.push({ id: `${spec.prefix}settings-missing`, message: `${spec.file} is missing.` });
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Settings;
    }
  } catch {
    // reported below
  }
  findings.push({
    id: `${spec.prefix}settings-invalid`,
    message: `${spec.file} is not valid JSON.`,
  });
  return undefined;
}

/** The hook wiring every agent needs: a blocking pre-tool hook on every tool and a post hook. */
function checkHooks(settings: Settings, spec: HookSpec): Finding[] {
  const findings: Finding[] = [];
  const pre = settings.hooks?.[spec.pre];
  const id = (s: string) => `${spec.prefix}${s}`;
  if (!hasHook(pre)) {
    findings.push({
      id: id('hook-pre-missing'),
      message: `No ${spec.pre} hook runs ${HOOK_MARKER}.`,
    });
  } else if (!hasHook(pre, true, spec.onFailure)) {
    // A narrower matcher (say `Bash`) leaves the other tools unguarded. Without onFailure "block",
    // a missing or crashing hook is a non-blocking error and the call runs.
    findings.push({
      id: id('hook-pre-not-blocking'),
      message: spec.onFailure
        ? `The ${spec.pre} hook for ${HOOK_MARKER} must match every tool ("matcher": "*") and set "onFailure": "block", or calls get through.`
        : `The ${spec.pre} hook for ${HOOK_MARKER} must match every tool ("matcher": "*"), or calls get through.`,
    });
  }
  if (!hasHook(settings.hooks?.[spec.post])) {
    findings.push({
      id: id('hook-post-missing'),
      message: `No ${spec.post} hook runs ${HOOK_MARKER}.`,
    });
  }
  return findings;
}

const stringList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((d): d is string => typeof d === 'string') : [];

function pinnedFalse(settings: Settings, spec: HookSpec, key: string): Finding[] {
  const value = settings[key];
  if (value === true) {
    return [{ id: `${spec.prefix}hooks-disabled`, message: `${key} is true in ${spec.file}.` }];
  }
  if (value !== false) {
    // Unset here, a `true` in the developer's user settings turns the hooks off.
    return [
      {
        id: `${spec.prefix}hooks-disable-not-pinned`,
        message: `Set "${key}": false in ${spec.file}, or a user-level setting can switch the hooks off.`,
      },
    ];
  }
  return [];
}

function checkClaude(settings: Settings): Finding[] {
  const spec = SPECS.claude;
  const findings = [
    ...checkHooks(settings, spec),
    ...pinnedFalse(settings, spec, 'disableAllHooks'),
  ];
  const permissions = settings['permissions'] as { deny?: unknown } | undefined;
  const deny = stringList(permissions?.deny);
  if (!deny.some((d) => d.startsWith('Read(') && d.includes('.env'))) {
    findings.push({
      id: 'deny-secret-read',
      message: 'permissions.deny has no Read rule for .env files.',
    });
  }
  if (!deny.some((d) => /^Bash\(git push\b.*(--force|-f)/.test(d))) {
    findings.push({
      id: 'deny-force-push',
      message: 'permissions.deny has no rule for git push --force.',
    });
  }
  return findings;
}

/** Named hooks or `v1:` hook keys in a disabled list that silence the policy hook. */
function disabledEntries(list: unknown, spec: HookSpec): Finding[] {
  const hits = stringList(list).filter(
    (e) =>
      e.includes(HOOK_MARKER) ||
      e.startsWith(`v1:${spec.pre}:`) ||
      e.startsWith(`v1:${spec.post}:`),
  );
  return hits.length === 0
    ? []
    : [
        {
          id: `${spec.prefix}hook-disabled`,
          message: `${spec.file} disables the agent-policy hook (${hits.join(', ')}).`,
        },
      ];
}

function checkQwen(settings: Settings): Finding[] {
  const spec = SPECS.qwen;
  return [
    ...checkHooks(settings, spec),
    ...pinnedFalse(settings, spec, 'disableAllHooks'),
    ...disabledEntries(settings.hooks?.['disabled'], spec),
  ];
}

function checkGemini(settings: Settings): Finding[] {
  const spec = SPECS.gemini;
  const findings = checkHooks(settings, spec);
  const config = settings['hooksConfig'] as { enabled?: unknown; disabled?: unknown } | undefined;
  if (config?.enabled === false) {
    findings.push({
      id: 'gemini-hooks-disabled',
      message: `hooksConfig.enabled is false in ${spec.file}.`,
    });
  } else if (config?.enabled !== true) {
    findings.push({
      id: 'gemini-hooks-disable-not-pinned',
      message: `Set "hooksConfig": { "enabled": true } in ${spec.file}, or a user-level setting can switch the hooks off.`,
    });
  }
  return [...findings, ...disabledEntries(config?.disabled, spec)];
}

/**
 * Lines of a TOML file that switch Codex hooks off: `hooks = false` (or the deprecated
 * `codex_hooks`) in `[features]`, or the dotted `features.hooks = false`. A line scan, not a TOML
 * parser: it is enough for the forms Codex documents.
 */
export function codexHooksOff(toml: string): boolean {
  let section = '';
  for (const raw of toml.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      section = (header[1] ?? '').trim();
      continue;
    }
    const key = /^"?([\w.]+)"?\s*=\s*false$/.exec(line)?.[1];
    if (!key) continue;
    const full = section ? `${section}.${key}` : key;
    if (full === 'features.hooks' || full === 'features.codex_hooks') return true;
  }
  return false;
}

function checkCodex(root: string, settings: Settings): Finding[] {
  const findings = checkHooks(settings, SPECS.codex);
  const configPath = join(root, '.codex', 'config.toml');
  if (existsSync(configPath) && codexHooksOff(readFileSync(configPath, 'utf8'))) {
    findings.push({
      id: 'codex-hooks-disabled',
      message: '.codex/config.toml sets [features] hooks = false.',
    });
  }
  return findings;
}

function checkAgent(root: string, agent: Agent): Finding[] {
  const findings: Finding[] = [];
  const settings = readSettings(root, SPECS[agent], findings);
  if (!settings) return findings;
  switch (agent) {
    case 'claude':
      return checkClaude(settings);
    case 'codex':
      return checkCodex(root, settings);
    case 'qwen':
      return checkQwen(settings);
    case 'gemini':
      return checkGemini(settings);
  }
}

/** Verify a repository has the policy file and each agent's guardrail settings. */
export function checkRepo(root: string, opts: CheckOptions = {}): Finding[] {
  const policyPath = opts.policyPath ?? 'policy/AI_CODING_AGENT_POLICY.md';
  const findings: Finding[] = [];

  const policy = join(root, policyPath);
  if (!existsSync(policy)) {
    findings.push({ id: 'policy-missing', message: `${policyPath} is missing.` });
  } else if (!/^#\s+\S/m.test(readFileSync(policy, 'utf8'))) {
    findings.push({ id: 'policy-empty', message: `${policyPath} has no content.` });
  }
  if (policyHome(root).conflict) {
    findings.push({
      id: 'policy-config-conflict',
      message:
        'Both .rollcage/agent-policy.yml and .claude/agent-policy.yml exist; the hook blocks every call until one is removed.',
    });
  }
  for (const agent of opts.agents ?? ['claude']) findings.push(...checkAgent(root, agent));
  return findings;
}

/**
 * The pre- and post-tool hook wiring of one agent's settings file, without the other checks: what
 * the SessionStart hook reports before any tool call.
 */
export function hookFindings(root: string, agent: Agent): Finding[] {
  const findings: Finding[] = [];
  const settings = readSettings(root, SPECS[agent], findings);
  return settings ? checkHooks(settings, SPECS[agent]) : findings;
}

/**
 * Agents with no SessionStart hook running agent-policy. A note, not a failure: the guard works
 * without it, the developer just is not told at session start whether it is loaded.
 */
export function startNotes(root: string, agents: Agent[]): string[] {
  return agents.flatMap((agent) => {
    // check reports a missing or invalid file; here it just means nothing to note.
    const settings = readSettings(root, SPECS[agent], []);
    return !settings || hasHook(settings.hooks?.[START_EVENT])
      ? []
      : [
          `${agent}: no ${START_EVENT} hook runs ${HOOK_MARKER}, so a session does not show whether the guard is loaded. Re-run rollcage-init or add it from the piece 02 templates.`,
        ];
  });
}

/** What `check` cannot see from the repository, per agent: it lives on each developer's machine. */
export function checkNotes(agents: Agent[]): string[] {
  const notes: Record<Agent, string | undefined> = {
    claude: undefined,
    codex:
      'codex: each developer must trust the project and approve the hook once with /hooks (trust is hash-pinned in ~/.codex). That cannot be checked from CI; run `agent-policy selftest --agent codex` locally.',
    qwen: 'qwen: project hooks run only after each developer approves them once in an interactive session (~/.qwen/hookApprovals.json) or trusts the folder. That cannot be checked from CI.',
    gemini:
      'gemini: project hooks run only in a trusted folder. That cannot be checked from CI; run `agent-policy selftest --agent gemini` locally.',
  };
  return agents.flatMap((a) => notes[a] ?? []);
}
