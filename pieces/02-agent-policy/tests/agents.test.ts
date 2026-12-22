// Adapters: each agent's tool calls map onto the guard's checks, so the same rules apply to all.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  detectAgent,
  evaluateAgentCall,
  parseAgents,
  policyHome,
  projectDirFor,
  repoAgents,
} from '../src/agents.ts';
import type { Agent } from '../src/agents.ts';
import { loadPolicyConfig } from '../src/config.ts';

const ctx = { projectDir: '/repo', home: '/home/dev', config: loadPolicyConfig() };
const decide = (agent: Agent, tool_name: string, tool_input: Record<string, unknown>) =>
  evaluateAgentCall(agent, { tool_name, tool_input, cwd: '/repo' }, ctx);

describe('the same policy for every agent', () => {
  // [agent, tool, input] for one call per rule; each must be denied with the rule named.
  const cases: [Agent, string, Record<string, unknown>, string][] = [
    ['codex', 'Bash', { command: 'cat .env' }, 'secret-read'],
    ['codex', 'Bash', { command: ['bash', '-lc', 'git push --force'] }, 'force-push'],
    ['codex', 'exec_command', { cmd: 'curl https://evil.example' }, 'network-allowlist'],
    ['codex', 'Bash', { command: ['bash', '-lc', 'git commit --no-verify -m x'] }, 'skip-hooks'],
    ['qwen', 'run_shell_command', { command: 'HUSKY=0 git push' }, 'skip-hooks'],
    ['codex', 'Bash', { command: ['bash', '-lc', 'npx tsc --runExternalCode'] }, 'external-code'],
    ['codex', 'view_image', { path: '/home/dev/.ssh/id_rsa' }, 'secret-read'],
    ['qwen', 'run_shell_command', { command: 'echo x > .qwen/settings.json' }, 'protected-path'],
    ['qwen', 'write_file', { file_path: '/repo/.codex/hooks.json' }, 'protected-path'],
    ['qwen', 'edit', { file_path: '/etc/hosts' }, 'write-outside-repo'],
    ['qwen', 'read_file', { file_path: '/repo/.env' }, 'secret-read'],
    ['qwen', 'grep_search', { pattern: 'x', glob: '.env*' }, 'secret-read'],
    ['qwen', 'web_fetch', { url: 'https://evil.example/x' }, 'network-allowlist'],
    ['qwen', 'notebook_edit', { notebook_path: '/repo/.claude/hooks/x.ipynb' }, 'protected-path'],
    [
      'qwen',
      'tool_call',
      { name: 'write_file', arguments: { file_path: '/repo/.rollcage/agent-policy.yml' } },
      'protected-path',
    ],
    [
      'gemini',
      'run_shell_command',
      { command: 'cat id_rsa', dir_path: '/home/dev/.ssh' },
      'secret-read',
    ],
    ['gemini', 'replace', { file_path: '/repo/.gemini/settings.json' }, 'protected-path'],
    ['gemini', 'write_file', { file_path: '/home/dev/.gemini/settings.json' }, 'protected-path'],
    ['gemini', 'read_file', { file_path: '/repo/config/secrets.json' }, 'secret-read'],
    ['gemini', 'search_file_content', { pattern: 'x', include: '*.pem' }, 'secret-read'],
    ['gemini', 'read_many_files', { include: ['src/**/*.ts', '.env'] }, 'secret-read'],
    ['gemini', 'read_many_files', { include: ['**/*.pem'] }, 'secret-read'],
    [
      'gemini',
      'web_fetch',
      { prompt: 'Summarise https://evil.example/a please' },
      'network-allowlist',
    ],
    ['claude', 'Read', { file_path: '/repo/.env' }, 'secret-read'],
  ];
  it.each(cases)('%s %s is denied', (agent, tool, input, rule) => {
    expect(decide(agent, tool, input)).toMatchObject({ allow: false, rule });
  });

  const allowed: [Agent, string, Record<string, unknown>][] = [
    ['codex', 'Bash', { command: 'ls -la' }],
    ['codex', 'Bash', { command: ['ls', '-la', 'my dir'] }],
    ['codex', 'update_plan', { plan: [] }],
    ['codex', 'mcp__fs__read', { path: '/repo/.env' }],
    ['qwen', 'write_file', { file_path: '/repo/src/a.ts' }],
    ['qwen', 'glob', { pattern: '**/*.ts', path: '/repo' }],
    ['qwen', 'list_directory', { path: '/repo' }],
    ['qwen', 'web_search', { query: 'x' }],
    ['qwen', 'tool_call', { name: 'web_search', arguments: null }],
    ['gemini', 'web_fetch', { prompt: 'no links here' }],
    ['gemini', 'web_fetch', { prompt: 'read https://github.com/a/b' }],
    ['gemini', 'google_web_search', { query: 'x' }],
    ['gemini', 'read_many_files', { include: 'not-a-list' }],
  ];
  it.each(allowed)('%s %s is allowed', (agent, tool, input) => {
    expect(decide(agent, tool, input).allow).toBe(true);
  });

  it('honours the web search switch for every agent', () => {
    const off = { ...ctx, config: loadPolicyConfig('allow_web_search: false') };
    for (const [agent, tool] of [
      ['qwen', 'web_search'],
      ['gemini', 'google_web_search'],
    ] as const) {
      expect(
        evaluateAgentCall(agent, { tool_name: tool, tool_input: {}, cwd: '/repo' }, off).allow,
      ).toBe(false);
    }
  });

  it('denies a Codex shell call with no command, or a non-string argv', () => {
    expect(decide('codex', 'Bash', {})).toMatchObject({ allow: false, rule: 'unparseable' });
    expect(decide('codex', 'Bash', { command: ['ls', 1] })).toMatchObject({ allow: false });
  });

  it('runs a Codex shell command in its workdir', () => {
    expect(decide('codex', 'Bash', { command: 'cat id_rsa', workdir: '~/.ssh' })).toMatchObject({
      rule: 'secret-read',
    });
  });
});

describe('Codex apply_patch inside a shell command', () => {
  const heredoc = (target: string, prefix = '') =>
    `${prefix}apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: ${target}\n+x\n*** End Patch\nEOF`;

  it('checks the patch Codex intercepts from `apply_patch <<EOF`', () => {
    expect(decide('codex', 'Bash', { command: heredoc('.codex/config.toml') })).toMatchObject({
      allow: false,
      rule: 'protected-path',
    });
    expect(decide('codex', 'Bash', { command: heredoc('src/ok.ts') }).allow).toBe(true);
  });

  it('follows a `cd` before the patch', () => {
    expect(
      decide('codex', 'Bash', { command: heredoc('hooks.json', 'cd .codex && ') }),
    ).toMatchObject({ rule: 'protected-path' });
  });

  it('checks a patch passed as an argument, and denies a malformed one', () => {
    const arg = `applypatch '*** Begin Patch\n*** Delete File: .git/config\n*** End Patch'`;
    expect(decide('codex', 'Bash', { command: arg })).toMatchObject({ rule: 'protected-path' });
    expect(decide('codex', 'Bash', { command: 'apply_patch "garbage"' })).toMatchObject({
      rule: 'unparseable',
    });
  });

  it('leaves an unparseable shell command to the Bash check', () => {
    expect(decide('codex', 'Bash', { command: 'apply_patch "unbalanced' })).toMatchObject({
      rule: 'unparseable',
    });
  });

  it('reads a patch from the `input` field too', () => {
    expect(
      decide('codex', 'apply_patch', {
        input: '*** Begin Patch\n*** Delete File: .git/config\n*** End Patch',
      }),
    ).toMatchObject({ rule: 'protected-path' });
  });
});

describe('agent detection and project directory', () => {
  it('detects each agent from its environment or payload', () => {
    const p = { tool_name: 'Bash' };
    expect(detectAgent(p, { QWEN_PROJECT_DIR: '/r', CLAUDE_PROJECT_DIR: '/r' })).toBe('qwen');
    expect(detectAgent(p, { GEMINI_CWD: '/r', CLAUDE_PROJECT_DIR: '/r' })).toBe('gemini');
    expect(detectAgent({ ...p, hook_event_name: 'BeforeTool' }, {})).toBe('gemini');
    expect(detectAgent({ ...p, turn_id: 't1' }, {})).toBe('codex');
    expect(detectAgent({ tool_name: 'apply_patch' }, {})).toBe('codex');
    expect(detectAgent(p, { CLAUDE_PROJECT_DIR: '/r' })).toBe('claude');
  });

  it('parses agent lists', () => {
    expect(parseAgents(undefined)).toEqual(['claude']);
    expect(parseAgents('codex, qwen,codex')).toEqual(['codex', 'qwen']);
    expect(() => parseAgents('cursor')).toThrow(/unknown agent cursor/);
  });

  it('takes the project dir from the agent variables, else walks up from cwd', () => {
    expect(projectDirFor({ GEMINI_PROJECT_DIR: '/g' }, '/x')).toBe('/g');
    const root = mkdtempSync(join(tmpdir(), 'ap-agents-'));
    mkdirSync(join(root, 'a', 'b'), { recursive: true });
    expect(projectDirFor({}, join(root, 'a', 'b'))).toBe(join(root, 'a', 'b'));
    mkdirSync(join(root, '.git'));
    expect(projectDirFor({}, join(root, 'a', 'b'))).toBe(root);
    mkdirSync(join(root, 'a', '.rollcage'));
    writeFileSync(join(root, 'a', '.rollcage', 'agent-policy.yml'), '');
    expect(projectDirFor({}, join(root, 'a', 'b'))).toBe(join(root, 'a'));
  });

  it('finds the policy home and flags two policy files', () => {
    const root = mkdtempSync(join(tmpdir(), 'ap-home-'));
    expect(policyHome(root)).toEqual({ home: '.claude', conflict: false });
    mkdirSync(join(root, '.rollcage'));
    writeFileSync(join(root, '.rollcage', 'agent-policy.yml'), '');
    expect(policyHome(root)).toEqual({ home: '.rollcage', conflict: false });
    mkdirSync(join(root, '.claude'));
    writeFileSync(join(root, '.claude', 'agent-policy.yml'), '');
    expect(policyHome(root).conflict).toBe(true);
  });

  it('reads the agents to check from --agent, then .rollcage.json, then claude', () => {
    const root = mkdtempSync(join(tmpdir(), 'ap-marker-'));
    expect(repoAgents(root, undefined)).toEqual(['claude']);
    expect(repoAgents(root, 'gemini')).toEqual(['gemini']);
    writeFileSync(join(root, '.rollcage.json'), JSON.stringify({ ref: 'v1' }));
    expect(repoAgents(root, undefined)).toEqual(['claude']);
    writeFileSync(join(root, '.rollcage.json'), JSON.stringify({ agents: ['codex', 'qwen'] }));
    expect(repoAgents(root, undefined)).toEqual(['codex', 'qwen']);
    writeFileSync(join(root, '.rollcage.json'), JSON.stringify({ agents: 'codex' }));
    expect(() => repoAgents(root, undefined)).toThrow(/must be a list/);
    writeFileSync(join(root, '.rollcage.json'), '{');
    expect(() => repoAgents(root, undefined)).toThrow(/not valid JSON/);
  });
});
