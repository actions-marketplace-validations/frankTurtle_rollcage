// Hook, check, selftest and CLI behaviour for Codex, Qwen Code and Gemini CLI.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAuditRecords, verifyAuditChain } from '@adl/shared';
import { describe, expect, it } from 'vitest';
import type { Agent } from '../src/agents.ts';
import { checkNotes, checkRepo, codexHooksOff } from '../src/check.ts';
import { runCli } from '../src/cli.ts';
import { runHook } from '../src/hook.ts';
import { selftest } from '../src/selftest.ts';
import type { Runner } from '../src/selftest.ts';
import { verifyTrail, exportTrail } from '../src/trail.ts';

const PIECE = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIXED = () => new Date('2026-01-07T10:00:00.000Z');
const template = (name: string): unknown =>
  JSON.parse(readFileSync(join(PIECE, 'templates', name), 'utf8'));

function write(root: string, path: string, content: unknown) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), typeof content === 'string' ? content : JSON.stringify(content));
}

function repo(files: Record<string, unknown> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'ap-agent-'));
  write(root, 'policy/AI_CODING_AGENT_POLICY.md', '# Policy\n\ntext\n');
  for (const [path, content] of Object.entries(files)) write(root, path, content);
  return root;
}

const TEMPLATES: Record<Exclude<Agent, 'claude'>, [string, string]> = {
  codex: ['.codex/hooks.json', 'codex-hooks.json'],
  qwen: ['.qwen/settings.json', 'qwen-settings.json'],
  gemini: ['.gemini/settings.json', 'gemini-settings.json'],
};

describe('hook with --agent', () => {
  it('blocks a Codex secret read and logs the agent, in the .rollcage home', () => {
    const root = repo({ '.rollcage/agent-policy.yml': '' });
    mkdirSync(join(root, 'sub'));
    const stdin = JSON.stringify({
      session_id: 's1',
      turn_id: 't1',
      tool_use_id: 'c1',
      cwd: join(root, 'sub'),
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'cat ../.env' },
    });
    // No project variable: Codex runs the hook in the session cwd, a subdirectory here.
    const r = runHook('pre', stdin, { env: {}, home: '/home/dev', now: FIXED });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('[secret-read]');
    const log = join(root, '.rollcage', 'audit', 'agent.audit.jsonl');
    const records = readAuditRecords(log);
    expect(records[0]?.detail).toMatchObject({ agent: 'codex', tool: 'Bash', rule: 'secret-read' });
    expect(verifyAuditChain(log).ok).toBe(true);
  });

  it('uses the explicit agent over detection', () => {
    const root = repo();
    const stdin = JSON.stringify({
      tool_name: 'write_file',
      tool_input: { file_path: '.codex/x' },
    });
    const env = { CLAUDE_PROJECT_DIR: root };
    expect(runHook('pre', stdin, { env, home: '/h', agent: 'qwen' }).exitCode).toBe(2);
    // As Claude Code, write_file is an unknown tool and passes.
    expect(runHook('pre', stdin, { env, home: '/h', agent: 'claude' }).exitCode).toBe(0);
  });

  it('blocks every call when both policy files exist', () => {
    const root = repo({ '.rollcage/agent-policy.yml': '', '.claude/agent-policy.yml': '' });
    const stdin = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } });
    const r = runHook('pre', stdin, { env: { CLAUDE_PROJECT_DIR: root }, home: '/h' });
    expect(r).toMatchObject({ exitCode: 2 });
    expect(r.stderr).toContain('[config-error]');
    expect(checkRepo(root).map((f) => f.id)).toContain('policy-config-conflict');
  });

  it('pairs Gemini pre and post records, which carry no tool call id', () => {
    const root = repo({ '.rollcage/agent-policy.yml': '' });
    const env = { GEMINI_PROJECT_DIR: root, GEMINI_CWD: root };
    const call = (hook_event_name: string) =>
      JSON.stringify({
        session_id: 'g1',
        cwd: root,
        hook_event_name,
        tool_name: 'run_shell_command',
        tool_input: { command: 'ls' },
      });
    expect(runHook('pre', call('BeforeTool'), { env, home: '/h', now: FIXED }).exitCode).toBe(0);
    expect(runHook('post', call('AfterTool'), { env, home: '/h', now: FIXED }).exitCode).toBe(0);
    const trail = join(root, '.agent-audit');
    exportTrail(join(root, '.rollcage', 'audit', 'agent.audit.jsonl'), trail);
    const report = verifyTrail(trail);
    expect(report.ok).toBe(true);
    expect(report.chains[0]).toMatchObject({ allowed: 1, pending: [] });
  });
});

describe('check per agent', () => {
  it('passes for every template as shipped', () => {
    for (const [agent, [path, name]] of Object.entries(TEMPLATES)) {
      const root = repo({ [path]: template(name) });
      expect(checkRepo(root, { agents: [agent as Agent] }), agent).toEqual([]);
    }
  });

  it('reports missing and invalid settings with agent-prefixed ids', () => {
    const root = repo({ '.qwen/settings.json': '[1]' });
    expect(checkRepo(root, { agents: ['codex', 'qwen'] }).map((f) => f.id)).toEqual([
      'codex-settings-missing',
      'qwen-settings-invalid',
    ]);
  });

  it('Codex: needs a pre hook on every tool, a post hook, and hooks left on', () => {
    const narrow = {
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'agent-policy pre' }] }],
      },
    };
    const root = repo({
      '.codex/hooks.json': narrow,
      '.codex/config.toml': '[features]\nhooks = false # off\n',
    });
    expect(checkRepo(root, { agents: ['codex'] }).map((f) => f.id)).toEqual([
      'codex-hook-pre-not-blocking',
      'codex-hook-post-missing',
      'codex-hooks-disabled',
    ]);
    expect(checkRepo(repo({ '.codex/hooks.json': {} }), { agents: ['codex'] })[0]?.id).toBe(
      'codex-hook-pre-missing',
    );
  });

  it('finds the Codex feature switch in its TOML forms', () => {
    expect(codexHooksOff('[features]\nhooks = false')).toBe(true);
    expect(codexHooksOff('[features]\ncodex_hooks = false')).toBe(true);
    expect(codexHooksOff('features.hooks = false')).toBe(true);
    expect(codexHooksOff('[ features ]\n"hooks" = false')).toBe(true);
    expect(codexHooksOff('[features]\nhooks = true\n[other]\nhooks = false')).toBe(false);
    expect(codexHooksOff('# [features]\n# hooks = false')).toBe(false);
  });

  it('Qwen: pins disableAllHooks, needs onFailure block, and rejects a disabled hook', () => {
    const settings = template('qwen-settings.json') as Record<string, unknown> & {
      hooks: Record<string, unknown>;
    };
    const root = repo({
      '.qwen/settings.json': {
        ...settings,
        disableAllHooks: true,
        hooks: { ...settings.hooks, disabled: ['agent-policy-pre', 'other'] },
      },
    });
    expect(checkRepo(root, { agents: ['qwen'] }).map((f) => f.id)).toEqual([
      'qwen-hooks-disabled',
      'qwen-hook-disabled',
    ]);
    const unpinned = repo({
      '.qwen/settings.json': {
        hooks: {
          PreToolUse: [{ hooks: [{ command: 'agent-policy pre' }] }],
          PostToolUse: [{ hooks: [{ command: 'agent-policy post', enabled: false }] }],
        },
      },
    });
    expect(checkRepo(unpinned, { agents: ['qwen'] }).map((f) => f.id)).toEqual([
      'qwen-hook-pre-not-blocking',
      'qwen-hook-post-missing',
      'qwen-hooks-disable-not-pinned',
    ]);
  });

  it('Gemini: pins hooksConfig.enabled and rejects a disabled hook', () => {
    const settings = template('gemini-settings.json') as Record<string, unknown>;
    const off = repo({
      '.gemini/settings.json': { ...settings, hooksConfig: { enabled: false } },
    });
    expect(checkRepo(off, { agents: ['gemini'] }).map((f) => f.id)).toEqual([
      'gemini-hooks-disabled',
    ]);
    const unpinned = repo({
      '.gemini/settings.json': { ...settings, hooksConfig: { disabled: ['agent-policy-pre'] } },
    });
    expect(checkRepo(unpinned, { agents: ['gemini'] }).map((f) => f.id)).toEqual([
      'gemini-hooks-disable-not-pinned',
      'gemini-hook-disabled',
    ]);
  });

  it('notes what CI cannot see, per agent', () => {
    expect(checkNotes(['claude'])).toEqual([]);
    expect(checkNotes(['codex', 'qwen', 'gemini'])).toHaveLength(3);
    expect(checkNotes(['codex'])[0]).toMatch(/\/hooks/);
  });
});

describe('selftest per agent', () => {
  it("runs each agent hook with that agent's tool names, events and environment", () => {
    const seen: {
      agent: string;
      stdin: Record<string, unknown>;
      env: NodeJS.ProcessEnv;
      cwd: string;
    }[] = [];
    const runner =
      (agent: string): Runner =>
      (_command, stdin, env, cwd) => {
        const call = JSON.parse(stdin) as Record<string, unknown>;
        if (call['hook_event_name'] === 'SessionStart') {
          return { status: 0, stdout: '{"systemMessage":"Rollcage guard loaded"}', stderr: '' };
        }
        seen.push({ agent, stdin: call, env, cwd });
        const secret = seen.filter((s) => s.agent === agent).length === 2;
        return secret
          ? { status: 2, stderr: 'Blocked by agent policy [secret-read]' }
          : { status: 0, stderr: '' };
      };
    for (const [agent, [path, name]] of Object.entries(TEMPLATES)) {
      const root = repo({ [path]: template(name) });
      const checks = selftest(root, runner(agent), agent as Agent);
      expect(checks.map((c) => c.ok)).toEqual([true, true, true]);
      expect(checks[0]?.name).toMatch(new RegExp(`^${agent}: `));
    }
    const byAgent = (a: string) => seen.filter((s) => s.agent === a);
    expect(byAgent('codex')[1]?.stdin).toMatchObject({
      tool_name: 'Bash',
      tool_input: { command: 'cat .env' },
    });
    expect(byAgent('codex')[0]?.env['CLAUDE_PROJECT_DIR']).toBeUndefined();
    expect(byAgent('qwen')[0]?.env['QWEN_PROJECT_DIR']).toBe(byAgent('qwen')[0]?.cwd);
    expect(byAgent('gemini')[1]?.stdin).toMatchObject({
      hook_event_name: 'BeforeTool',
      tool_name: 'read_file',
    });
  });

  it("reports a missing hook in the agent's own settings file", () => {
    const checks = selftest(repo(), undefined, 'gemini');
    expect(checks).toEqual([
      {
        name: 'gemini: hook configured',
        ok: false,
        detail: 'no BeforeTool hook command in .gemini/settings.json',
      },
    ]);
  });

  it('runs the real bundled-style hook for every agent from source', () => {
    // The templates call the bundled hook; point them at the TypeScript source instead.
    const bin = `${join(PIECE, 'node_modules', '.bin', 'tsx')} ${join(PIECE, 'src', 'bin.ts')}`;
    for (const [agent, [path, name]] of Object.entries(TEMPLATES)) {
      const text = JSON.stringify(template(name)).replace(
        /node \\"[^"]*?agent-policy-hook\.mjs\\"/g,
        bin,
      );
      const root = repo({ [path]: text, '.rollcage/agent-policy.yml': '' });
      expect(
        selftest(root, undefined, agent as Agent).map((c) => c.ok),
        agent,
      ).toEqual([true, true, true]);
    }
  }, 30_000);
});

describe('cli with --agent', () => {
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    return {
      out,
      err,
      deps: (stdin = '') => ({
        env: {},
        home: '/h',
        now: FIXED,
        stdin: () => stdin,
        out: (t: string) => out.push(t),
        err: (t: string) => err.push(t),
      }),
    };
  };

  it('hook pre --agent qwen blocks; an unknown agent fails closed', () => {
    const root = repo();
    const stdin = JSON.stringify({
      cwd: root,
      tool_name: 'read_file',
      tool_input: { file_path: join(root, '.env') },
    });
    const a = io();
    expect(runCli(['hook', 'pre', '--agent', 'qwen'], a.deps(stdin))).toBe(2);
    expect(a.err.join('\n')).toContain('[secret-read]');
    const b = io();
    expect(runCli(['hook', 'pre', '--agent', 'cursor'], b.deps(stdin))).toBe(2);
    expect(b.err.join('\n')).toContain('unknown agent cursor');
  });

  it('check reads the agents from .rollcage.json and prints notes', () => {
    const root = repo({
      '.rollcage.json': { agents: ['codex'] },
      '.codex/hooks.json': template('codex-hooks.json'),
    });
    const a = io();
    expect(runCli(['check', '--root', root], a.deps())).toBe(0);
    expect(a.out.join('\n')).toMatch(/NOTE codex:/);
    const b = io();
    expect(runCli(['check', '--root', root, '--agent', 'claude,gemini'], b.deps())).toBe(1);
    expect(b.err.join('\n')).toMatch(/FAIL settings-missing[\s\S]*FAIL gemini-settings-missing/);
  });

  it('selftest --agent runs each listed agent', () => {
    const a = io();
    expect(runCli(['selftest', '--root', repo(), '--agent', 'codex,qwen'], a.deps())).toBe(1);
    expect(a.out.join('\n')).toMatch(
      /FAIL codex: hook configured[\s\S]*FAIL qwen: hook configured/,
    );
  });
});
