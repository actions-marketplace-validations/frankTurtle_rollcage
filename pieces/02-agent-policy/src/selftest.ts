import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Agent } from './agents.js';
import { preEvent, settingsFile } from './check.js';

export interface SelftestCheck {
  name: string;
  ok: boolean;
  detail: string;
}

/** Runs a shell command with the given stdin, environment and directory. Injected for tests. */
export type Runner = (
  command: string,
  stdin: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
) => { status: number | null; stderr: string };

const realRunner: Runner = (command, stdin, env, cwd) => {
  const r = spawnSync('sh', ['-c', command], { input: stdin, env, cwd, encoding: 'utf8' });
  return { status: r.status, stderr: r.stderr ?? '' };
};

function preToolCommand(root: string, agent: Agent): string | undefined {
  const path = join(root, settingsFile(agent));
  if (!existsSync(path)) return undefined;
  try {
    const settings = JSON.parse(readFileSync(path, 'utf8')) as {
      hooks?: Record<string, { hooks?: { command?: unknown }[] }[] | undefined>;
    };
    const hooks = settings.hooks?.[preEvent(agent)]?.flatMap((g) => g.hooks ?? []) ?? [];
    return hooks.map((h) => h.command).find((c): c is string => typeof c === 'string');
  } catch {
    return undefined;
  }
}

/** A harmless call and a secret read, in each agent's own tool names. */
const SAMPLES: Record<
  Agent,
  { harmless: [string, object]; secret: (root: string) => [string, object] }
> = {
  claude: {
    harmless: ['Bash', { command: 'ls' }],
    secret: (root) => ['Read', { file_path: join(root, '.env') }],
  },
  codex: {
    harmless: ['Bash', { command: 'ls' }],
    secret: () => ['Bash', { command: 'cat .env' }],
  },
  qwen: {
    harmless: ['run_shell_command', { command: 'ls' }],
    secret: (root) => ['read_file', { file_path: join(root, '.env') }],
  },
  gemini: {
    harmless: ['run_shell_command', { command: 'ls' }],
    secret: (root) => ['read_file', { file_path: join(root, '.env') }],
  },
};

/** The environment each agent gives its hook commands. Codex sets no project variable. */
function agentEnv(agent: Agent, root: string): NodeJS.ProcessEnv {
  switch (agent) {
    case 'claude':
      return { CLAUDE_PROJECT_DIR: root };
    case 'codex':
      return {};
    case 'qwen':
      return { QWEN_PROJECT_DIR: root, CLAUDE_PROJECT_DIR: root, GEMINI_PROJECT_DIR: root };
    case 'gemini':
      return { GEMINI_PROJECT_DIR: root, GEMINI_CWD: root, CLAUDE_PROJECT_DIR: root };
  }
}

/**
 * Run an agent's pre-tool hook command exactly as the agent would, from its settings file, and
 * check that it lets a harmless call through and blocks a secret read. Run it after changing hook
 * code and before starting a session: a broken hook that blocks on failure stops every tool call,
 * and one that does not block on failure lets every call through.
 */
export function selftest(
  rootArg: string,
  run: Runner = realRunner,
  agent: Agent = 'claude',
): SelftestCheck[] {
  // Absolute, because the hook runs with the project as its working directory: a relative root
  // such as `../..` would then point somewhere else.
  const root = resolve(rootArg);
  const label = agent === 'claude' ? '' : `${agent}: `;
  const command = preToolCommand(root, agent);
  if (!command) {
    return [
      {
        name: `${label}hook configured`,
        ok: false,
        detail: `no ${preEvent(agent)} hook command in ${settingsFile(agent)}`,
      },
    ];
  }
  const dir = mkdtempSync(join(tmpdir(), 'agent-policy-selftest-'));
  try {
    // Drop inherited project variables: they would point the hook at another project.
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !/^(CLAUDE|QWEN|GEMINI)_/.test(k)),
    );
    const env = {
      ...inherited,
      ...agentEnv(agent, root),
      AGENT_POLICY_AUDIT: join(dir, 'audit.jsonl'),
    };
    const call = ([tool_name, tool_input]: [string, object]) =>
      run(
        command,
        JSON.stringify({
          session_id: 'selftest',
          tool_use_id: 'selftest',
          hook_event_name: preEvent(agent),
          cwd: root,
          tool_name,
          tool_input,
        }),
        env,
        root,
      );
    const allowed = call(SAMPLES[agent].harmless);
    const blocked = call(SAMPLES[agent].secret(root));
    return [
      {
        name: `${label}allows a harmless command`,
        ok: allowed.status === 0,
        detail:
          allowed.status === 0
            ? 'exit 0'
            : `exit ${allowed.status}: ${allowed.stderr.trim().slice(0, 200)}`,
      },
      {
        name: `${label}blocks reading .env`,
        ok: blocked.status === 2 && blocked.stderr.includes('secret-read'),
        detail: blocked.status === 2 ? 'exit 2' : `exit ${blocked.status} (the hook did not block)`,
      },
    ];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
