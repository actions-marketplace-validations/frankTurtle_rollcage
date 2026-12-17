import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.ts';
import { runHook } from '../src/hook.ts';
import { runSessionStart } from '../src/start.ts';
import { buildPredicate, exportTrail, reconcile, verifyTrail } from '../src/trail.ts';

const FIXED = () => new Date('2026-12-08T10:00:00.000Z');

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'ap-trail-'));
  const log = join(dir, '.claude', 'audit', 'agent.audit.jsonl');
  const trail = join(dir, '.agent-audit');
  const env = { CLAUDE_PROJECT_DIR: dir };
  /** One tool call: an allowed pre and, unless `open`, its post. */
  const call = (id: string, opts: { open?: boolean; deny?: boolean; session?: string } = {}) => {
    const stdin = JSON.stringify({
      session_id: opts.session ?? 's1',
      tool_use_id: id,
      cwd: dir,
      tool_name: 'Read',
      tool_input: { file_path: opts.deny ? join(dir, '.env') : join(dir, 'src', 'a.ts') },
    });
    runHook('pre', stdin, { env, home: '/home/dev', now: FIXED });
    if (!opts.open && !opts.deny) runHook('post', stdin, { env, home: '/home/dev', now: FIXED });
  };
  const chainDir = () => join(trail, readdirSync(trail)[0] as string);
  return { dir, log, trail, call, chainDir };
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
  });

describe('audit export', () => {
  it('copies only new records into numbered segments that verify as one chain', () => {
    const p = project();
    p.call('t1');
    p.call('t2', { deny: true });
    const first = exportTrail(p.log, p.trail);
    expect(first).toMatchObject({ records: 3, total: 3 });
    expect(first.written).toMatch(/00000000\.jsonl$/);

    p.call('t3');
    const second = exportTrail(p.log, p.trail);
    expect(second).toMatchObject({ records: 2, total: 5, chain: first.chain });
    expect(second.written).toMatch(/00000003\.jsonl$/);
    expect(exportTrail(p.log, p.trail)).toMatchObject({ written: null, records: 0 });

    const report = verifyTrail(p.trail);
    expect(report.problems).toEqual([]);
    expect(report.chains).toEqual([
      expect.objectContaining({
        id: first.chain,
        records: 5,
        segments: 2,
        sessions: 1,
        allowed: 2,
        denied: 1,
        pending: [],
      }),
    ]);
  });

  it('refuses when the local log no longer starts with what was exported', () => {
    const p = project();
    p.call('t1');
    const { chain } = exportTrail(p.log, p.trail);
    const lines = readFileSync(p.log, 'utf8').trim().split('\n');

    writeFileSync(p.log, `${lines[0]}\n`); // truncated
    expect(() => exportTrail(p.log, p.trail)).toThrow(/edited or truncated/);

    writeFileSync(p.log, `${lines[0]?.replace('"allow"', '"deny"')}\n`); // rewritten from scratch
    const rewritten = exportTrail(p.log, p.trail).chain; // a new chain, beside the old one
    expect(readdirSync(p.trail).sort()).toEqual([chain, rewritten].sort());
    expect(rewritten).not.toBe(chain);
  });

  it('refuses a log with a broken chain or no records', () => {
    const p = project();
    p.call('t1');
    const lines = readFileSync(p.log, 'utf8').trim().split('\n');
    writeFileSync(p.log, `${lines[1]}\n`);
    expect(() => exportTrail(p.log, p.trail)).toThrow(/chain broken at line 1/);
    writeFileSync(p.log, '');
    expect(() => exportTrail(p.log, p.trail)).toThrow(/no records/);
  });
});

describe('audit verify', () => {
  function exported() {
    const p = project();
    p.call('t1');
    p.call('t2');
    exportTrail(p.log, p.trail);
    p.call('t3');
    exportTrail(p.log, p.trail);
    return p;
  }

  it('catches an edited record', () => {
    const p = exported();
    const seg = join(p.chainDir(), '00000000.jsonl');
    writeFileSync(seg, readFileSync(seg, 'utf8').replace('"executed"', '"failed"'));
    expect(verifyTrail(p.trail).problems.join()).toMatch(
      /hash chain broken in 00000000\.jsonl at line 3/,
    );
  });

  it('catches a removed record and a removed segment', () => {
    const p = exported();
    const seg = join(p.chainDir(), '00000004.jsonl');
    const lines = readFileSync(seg, 'utf8').trim().split('\n');
    writeFileSync(seg, `${lines[1]}\n`);
    expect(verifyTrail(p.trail).problems.join()).toMatch(/broken in 00000004\.jsonl at line 1/);

    rmSync(seg);
    renameSync(join(p.chainDir(), '00000000.jsonl'), join(p.chainDir(), '00000001.jsonl'));
    expect(verifyTrail(p.trail).problems.join()).toMatch(
      /starts at record 1 .* missing or overlap/,
    );
  });

  it('catches a replaced first record, stray files and empty segments', () => {
    const p = exported();
    const seg = join(p.chainDir(), '00000000.jsonl');
    const lines = readFileSync(seg, 'utf8').trim().split('\n');
    writeFileSync(
      seg,
      `${[lines[0]?.replace('"allow"', '"deny"'), ...lines.slice(1)].join('\n')}\n`,
    );
    expect(verifyTrail(p.trail).problems.join()).toMatch(/start of the trail was replaced/);

    writeFileSync(seg, '');
    expect(verifyTrail(p.trail).problems.join()).toMatch(/00000000\.jsonl is empty/);
    writeFileSync(join(p.chainDir(), 'notes.txt'), 'x');
    expect(verifyTrail(p.trail).problems.join()).toMatch(/unexpected files notes\.txt/);
    writeFileSync(join(p.trail, 'stray.jsonl'), 'x');
    mkdirSync(join(p.trail, 'empty'));
    expect(verifyTrail(p.trail).problems).toEqual(
      expect.arrayContaining([
        'unexpected file stray.jsonl: the trail holds only chain directories',
        'empty: no segments',
      ]),
    );
  });

  it('fails a call that never finished, but only reports one still pending in the last segment', () => {
    const p = project();
    p.call('t1', { open: true });
    exportTrail(p.log, p.trail);
    expect(verifyTrail(p.trail)).toMatchObject({ ok: true, chains: [{ pending: ['t1'] }] });

    p.call('t2');
    exportTrail(p.log, p.trail);
    const report = verifyTrail(p.trail);
    expect(report.ok).toBe(false);
    expect(report.problems.join()).toMatch(/1 allowed call\(s\) never got a post record: t1/);
  });

  it('accepts a missing trail, and checks merged history against a base commit', () => {
    const p = exported();
    expect(verifyTrail(join(p.dir, 'none'))).toEqual({ ok: true, problems: [], chains: [] });

    git(p.dir, 'init', '-q');
    git(p.dir, 'add', '.agent-audit');
    git(p.dir, 'commit', '-qm', 'base');
    p.call('t4');
    exportTrail(p.log, p.trail);
    expect(verifyTrail(p.trail, { baseRef: 'HEAD', cwd: p.dir }).ok).toBe(true); // added only

    appendFileSync(join(p.chainDir(), '00000000.jsonl'), '');
    rmSync(join(p.chainDir(), '00000004.jsonl'));
    const report = verifyTrail(p.trail, { baseRef: 'HEAD', cwd: p.dir });
    expect(report.problems.join()).toMatch(
      /exported history changed since HEAD: D .*00000004\.jsonl/,
    );
  });

  it('builds a predicate only for a verified trail', () => {
    const p = exported();
    const report = verifyTrail(p.trail);
    expect(buildPredicate(report, 'abc')).toEqual({
      commit: 'abc',
      chains: [expect.objectContaining({ records: 6, segments: 2, pending: 0 })],
    });
    expect(() => buildPredicate({ ...report, ok: false }, 'abc')).toThrow(/verified/);
  });
});

describe('audit reconcile', () => {
  it('lists tool calls in the transcript that the hook never logged', () => {
    const p = project();
    p.call('toolu_a');
    p.call('toolu_b', { deny: true });
    const transcript = [
      { type: 'user', sessionId: 's1', message: { content: 'hi' } },
      ...['toolu_a', 'toolu_b', 'toolu_c'].map((id) => ({
        type: 'assistant',
        sessionId: 's1',
        message: { content: [{ type: 'tool_use', id, name: 'Read', input: {} }] },
      })),
    ]
      .map((l) => JSON.stringify(l))
      .join('\n');
    expect(reconcile(readFileSync(p.log, 'utf8'), `${transcript}\nnot json\n`)).toEqual({
      session: 's1',
      transcript: 3,
      observed: 2,
      unobserved: ['toolu_c'],
      startLogged: false,
    });
  });

  it("says whether the SessionStart hook logged this session's start", () => {
    const p = project();
    const start = (session: string) =>
      runSessionStart(JSON.stringify({ session_id: session, cwd: p.dir }), {
        env: { CLAUDE_PROJECT_DIR: p.dir },
        home: '/home/dev',
        now: FIXED,
      });
    start('other');
    p.call('toolu_a');
    const transcript = JSON.stringify({
      sessionId: 's1',
      message: { content: [{ type: 'tool_use', id: 'toolu_a' }] },
    });
    expect(reconcile(readFileSync(p.log, 'utf8'), transcript).startLogged).toBe(false);
    start('s1');
    expect(reconcile(readFileSync(p.log, 'utf8'), transcript).startLogged).toBe(true);
  });
});

describe('audit CLI', () => {
  const cli = (argv: string[], env: Record<string, string> = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = runCli(argv, {
      env,
      home: '/home/dev',
      stdin: () => '',
      out: (t) => out.push(t),
      err: (t) => err.push(t),
    });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  it('exports, verifies, writes a predicate and reconciles', () => {
    const p = project();
    p.call('toolu_a');
    expect(cli(['audit', 'export', '--log', p.log, '--dir', p.trail]).out).toMatch(/exported 2/);
    expect(cli(['audit', 'export', '--log', p.log, '--dir', p.trail]).out).toMatch(/nothing new/);

    const predicate = join(p.dir, 'predicate.json');
    const verified = cli(['audit', 'verify', '--dir', p.trail, '--predicate', predicate], {
      GITHUB_SHA: 'deadbeef',
    });
    expect(verified).toMatchObject({ code: 0 });
    expect(verified.out).toMatch(/verified\n .*2 records in 1 segment/);
    expect(JSON.parse(readFileSync(predicate, 'utf8'))).toMatchObject({ commit: 'deadbeef' });

    const transcript = join(p.dir, 't.jsonl');
    writeFileSync(transcript, JSON.stringify({ content: [{ type: 'tool_use', id: 'toolu_z' }] }));
    const r = cli(['audit', 'reconcile', '--log', p.log, '--transcript', transcript]);
    expect(r).toMatchObject({ code: 1, err: 'UNOBSERVED toolu_z' });
    expect(r.out).toMatch(/0\/1 tool calls/);

    expect(cli(['audit', 'reconcile', '--log', p.log]).code).toBe(2);
    expect(cli(['audit', 'nope']).err).toMatch(/export, verify or reconcile/);

    writeFileSync(join(p.trail, 'x'), '');
    expect(cli(['audit', 'verify', '--dir', p.trail])).toMatchObject({ code: 1 });
    expect(cli(['audit', 'verify', '--dir', join(p.dir, 'none')]).out).toMatch(
      /no exported chains/,
    );
  });
});
