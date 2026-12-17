import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAuditRecords } from '@adl/shared';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.ts';
import { startNotes } from '../src/check.ts';
import { runSessionStart } from '../src/start.ts';

const TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), '..', 'templates');
const FIXED = () => new Date('2026-12-17T10:00:00.000Z');

/** A project with the given files (relative path to text). */
function repo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'ap-start-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}
const template = (name: string) => readFileSync(join(TEMPLATES, name), 'utf8');
const claudeRepo = (extra: Record<string, string> = {}) =>
  repo({ '.claude/settings.json': template('settings.json'), ...extra });

const start = (dir: string, env: Record<string, string> = { CLAUDE_PROJECT_DIR: dir }) =>
  runSessionStart(JSON.stringify({ session_id: 's1', cwd: dir, source: 'startup' }), {
    env,
    home: '/home/dev',
    now: FIXED,
  });

describe('SessionStart hook', () => {
  it('says the guard is loaded, with the policy fingerprint, and logs the start', () => {
    const dir = claudeRepo({ '.claude/agent-policy.yml': 'audit_required: true\n' });
    const out = start(dir);
    expect(out.systemMessage).toMatch(
      /^Rollcage guard loaded \(dev, claude\): policy \.claude\/agent-policy\.yml sha256:[0-9a-f]{12}; every tool call is checked/,
    );
    expect(out.hookSpecificOutput).toMatchObject({ hookEventName: 'SessionStart' });
    const [record] = readAuditRecords(join(dir, '.claude/audit/agent.audit.jsonl'));
    expect(record).toMatchObject({
      action: 'session-start',
      decision: 'loaded',
      detail: { session: 's1', source: 'startup', agent: 'claude', version: 'dev' },
    });
  });

  it('a changed policy changes the fingerprint', () => {
    const a = start(claudeRepo({ '.claude/agent-policy.yml': 'audit_required: true\n' }));
    const b = start(claudeRepo({ '.claude/agent-policy.yml': 'audit_required: false\n' }));
    expect(a.systemMessage).not.toEqual(b.systemMessage);
  });

  it('says defaults when there is no policy config', () => {
    expect(start(claudeRepo()).systemMessage).toContain('policy defaults');
  });

  it('says NOT ready when the pre-tool hook is missing, so tool calls are unguarded', () => {
    const dir = repo({
      '.claude/settings.json': JSON.stringify({ hooks: { SessionStart: [] } }),
    });
    const out = start(dir);
    expect(out.systemMessage).toMatch(/^Rollcage guard NOT ready \(dev, claude\): /);
    expect(out.systemMessage).toContain('No PreToolUse hook runs agent-policy');
    expect(readAuditRecords(join(dir, '.claude/audit/agent.audit.jsonl'))[0]?.decision).toBe(
      'not-ready',
    );
  });

  it('says NOT ready when the policy config is invalid or duplicated', () => {
    const invalid = start(claudeRepo({ '.claude/agent-policy.yml': 'audit_required: maybe\n' }));
    expect(invalid.systemMessage).toContain('.claude/agent-policy.yml is invalid');
    const both = start(
      claudeRepo({ '.claude/agent-policy.yml': '', '.rollcage/agent-policy.yml': '' }),
    );
    expect(both.systemMessage).toContain('both .rollcage/agent-policy.yml');
  });

  it('says NOT ready when the audit log cannot be written', () => {
    const dir = claudeRepo();
    const out = start(dir, { CLAUDE_PROJECT_DIR: dir, AGENT_POLICY_AUDIT: dir });
    expect(out.systemMessage).toContain('cannot be written');
  });

  it("checks each agent's own settings file", () => {
    const dir = repo({
      '.rollcage/agent-policy.yml': '',
      '.codex/hooks.json': template('codex-hooks.json'),
    });
    const out = runSessionStart(JSON.stringify({ cwd: dir }), {
      env: {},
      home: '/home/dev',
      agent: 'codex',
    });
    expect(out.systemMessage).toMatch(/^Rollcage guard loaded \(dev, codex\): policy \.rollcage/);
  });

  it('the cli prints the JSON on stdout and exits 0, even on bad input', () => {
    const out: string[] = [];
    const code = runCli(['hook', 'start', '--agent', 'gemini'], {
      env: {},
      home: '/h',
      stdin: () => 'not json',
      out: (t) => out.push(t),
      err: () => undefined,
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(out[0] ?? '') as { systemMessage: string };
    expect(parsed.systemMessage).toMatch(/^Rollcage guard NOT ready \(dev, gemini\)/);
  });
});

describe('check notes a missing SessionStart hook', () => {
  it('notes agents whose settings have no SessionStart hook, and not the others', () => {
    const dir = repo({
      '.claude/settings.json': template('settings.json'),
      '.qwen/settings.json': JSON.stringify({ hooks: {} }),
    });
    expect(startNotes(dir, ['claude', 'qwen', 'gemini'])).toEqual([
      expect.stringMatching(/^qwen: no SessionStart hook runs agent-policy/),
    ]);
  });
});
