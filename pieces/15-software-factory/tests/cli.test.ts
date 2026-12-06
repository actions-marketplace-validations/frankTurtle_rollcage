import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { FakeLlm } from '@adl/shared';
import { describe, expect, it } from 'vitest';
import { main, parseEvent, processCheckRunner, type CliIo } from '../src/cli.js';
import { claudeProvider } from '../src/provider.js';
import { DEMO_CONFIG_YAML, DEMO_REPO, SCENARIOS } from '../src/scenarios.js';
import { Workspace } from '../src/workspace.js';
import { must, tmp } from './helpers.js';

function cli(env: Record<string, string | undefined> = {}, extra: Partial<CliIo> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    env,
    runCheck: () => async () => ({ code: 0, stdout: 'ok', stderr: '' }),
    ...extra,
  };
  return { out, err, run: (...argv: string[]) => main(argv, io) };
}

function setup(scenario: keyof typeof SCENARIOS, label = 'factory:ready') {
  const dir = tmp();
  const root = join(dir, 'repo');
  for (const [p, c] of Object.entries(DEMO_REPO)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  const s = must(SCENARIOS[scenario]);
  const f = (name: string, value: unknown) => {
    writeFileSync(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));
    return join(dir, name);
  };
  return {
    dir,
    root,
    f,
    config: f('factory.yaml', DEMO_CONFIG_YAML),
    event: f('event.json', {
      action: 'labeled',
      label: { name: label },
      sender: { login: 'bear', type: 'User' },
      issue: { number: s.issue.number, title: s.issue.title, body: s.issue.body },
    }),
    script: f('script.json', s.turns),
    after: f('after.json', s.afterResume ?? []),
  };
}

describe('cli', () => {
  it('prints usage, schema and validates config', async () => {
    const c = cli();
    expect(await c.run('nope')).toBe(2);
    expect(await c.run('schema')).toBe(0);
    expect(JSON.parse(must(c.out[0])).title).toMatch(/factory.yaml/);
    const s = setup('fix');
    expect(await c.run('validate', '--config', s.config)).toBe(0);
    expect(await c.run('validate')).toBe(2);
    expect(await c.run('validate', '--bogus')).toBe(2);
    expect(await c.run('validate', '--config', s.f('bad.yaml', 'version: 9'))).toBe(1);
  });

  it('decides intake with the kill switch', async () => {
    const s = setup('fix');
    const on = cli({ FACTORY_ENABLED: 'true' });
    await on.run('intake', '--config', s.config, '--event', s.event, '--permission', 'write');
    expect(JSON.parse(must(on.out[0]))).toMatchObject({ proceed: true, kind: 'start' });
    const off = cli({ FACTORY_ENABLED: 'false' });
    await off.run('intake', '--config', s.config, '--event', s.event, '--permission', 'write');
    expect(JSON.parse(must(off.out[0])).proceed).toBe(false);
  });

  it('runs, verifies, issues and checks a receipt, and summarizes', async () => {
    const s = setup('fix');
    const c = cli();
    const rec = join(s.dir, 'record.json');
    expect(
      await c.run(
        'run',
        '--config',
        s.config,
        '--event',
        s.event,
        '--root',
        s.root,
        '--base-sha',
        'abc',
        '--out',
        rec,
        '--model',
        'script',
        '--script',
        s.script,
      ),
    ).toBe(0);
    expect(c.out[0]).toMatch(/^completed/);
    expect(readFileSync(join(s.root, 'src/greeting.ts'), 'utf8')).toContain("'world'");

    const ws = Workspace.inMemory(DEMO_REPO);
    ws.apply(JSON.parse(readFileSync(rec, 'utf8')).changes);
    const patch = s.f('change.patch', ws.diff());
    const results = s.f(
      'results.json',
      ['tests', '04', '05', '06'].map((piece) => ({ piece, name: piece, outcome: 'success' })),
    );
    const ver = join(s.dir, 'verification.json');
    expect(
      await c.run(
        'verify',
        '--config',
        s.config,
        '--results',
        results,
        '--diff',
        patch,
        '--out',
        ver,
      ),
    ).toBe(0);
    const sbom = s.f('sbom.json', '{}');
    const pred = join(s.dir, 'predicate.json');
    expect(
      await c.run(
        'receipt',
        '--record',
        rec,
        '--verification',
        ver,
        '--sbom',
        sbom,
        '--predicate',
        pred,
      ),
    ).toBe(0);
    const statement = s.f('statement.json', {
      _type: 'https://in-toto.io/Statement/v1',
      subject: [
        {
          name: 'factory-42.patch',
          digest: { sha256: (await import('@adl/shared')).sha256Hex(readFileSync(patch, 'utf8')) },
        },
      ],
      predicateType: 'https://github.com/frankTurtle/rollcage/software-factory/receipt/v1',
      predicate: JSON.parse(readFileSync(pred, 'utf8')),
    });
    expect(
      await c.run(
        'check-receipt',
        '--statement',
        statement,
        '--patch',
        patch,
        '--record',
        rec,
        '--sbom',
        sbom,
      ),
    ).toBe(0);
    expect(
      await c.run(
        'check-receipt',
        '--statement',
        statement,
        '--patch',
        s.config,
        '--record',
        rec,
        '--sbom',
        sbom,
      ),
    ).toBe(1);
    expect(await c.run('summary', '--record', rec, '--verification', ver)).toBe(0);
    expect(c.out.at(-1)).toContain('Independent verification: passed');

    const fresh = setup('fix');
    expect(await c.run('apply', '--record', rec, '--root', fresh.root)).toBe(0);
    expect(readFileSync(join(fresh.root, 'src/greeting.ts'), 'utf8')).toContain("'world'");
    expect(await c.run('checks', '--config', s.config, '--root', s.root)).toBe(0);
    const failingChecks = cli(
      {},
      { runCheck: () => async () => ({ code: 1, stdout: 'bad', stderr: '' }) },
    );
    expect(await failingChecks.run('checks', '--config', s.config, '--root', s.root)).toBe(1);
    expect(failingChecks.out.join('\n')).toContain('FAILED: tests');

    const failing = s.f('failing.json', [{ piece: 'tests', name: 'tests', outcome: 'failure' }]);
    expect(
      await c.run(
        'verify',
        '--config',
        s.config,
        '--results',
        failing,
        '--diff',
        patch,
        '--out',
        ver,
      ),
    ).toBe(1);
  });

  it('suspends, prints a digest, and resumes only with a valid decision', async () => {
    const s = setup('dependency');
    const c = cli();
    const rec = join(s.dir, 'record.json');
    await c.run(
      'run',
      '--config',
      s.config,
      '--event',
      s.event,
      '--root',
      s.root,
      '--base-sha',
      'abc',
      '--out',
      rec,
      '--model',
      'script',
      '--script',
      s.script,
    );
    expect(c.out[0]).toMatch(/^suspended/);
    const digest = must(c.out[1]).replace('digest: ', '');
    await c.run('digest', '--record', rec);
    expect(c.out.at(-1)).toBe(digest);
    const args = [
      'resume',
      '--config',
      s.config,
      '--record',
      rec,
      '--digest',
      digest,
      '--root',
      s.root,
      '--by',
      'bear',
      '--model',
      'script',
      '--script',
      s.after,
    ];
    expect(await c.run(...args, '--decision', 'maybe', '--out', rec)).toBe(2);
    const out = join(s.dir, 'resumed.json');
    expect(await c.run('apply', '--record', rec, '--root', s.root)).toBe(2);
    expect(await c.run(...args, '--decision', 'approve', '--out', out)).toBe(0);
    expect(c.out.at(-1)).toMatch(/^completed/);
    const noLedger = s.f('noledger.json', {
      ...JSON.parse(readFileSync(rec, 'utf8')),
      ledger: null,
    });
    expect(
      await c.run(
        'check-receipt',
        '--statement',
        s.config,
        '--patch',
        s.config,
        '--record',
        noLedger,
      ),
    ).toBe(2);
  });

  it('records a refusal when factory.yaml is missing, and uses the injected Claude provider', async () => {
    const s = setup('fix');
    const c = cli(
      {},
      {
        provider: () =>
          claudeProvider(new FakeLlm([JSON.stringify({ say: 'nothing to do', tool_calls: [] })])),
      },
    );
    const rec = join(s.dir, 'record.json');
    await c.run('run', '--event', s.event, '--root', s.root, '--base-sha', 'abc', '--out', rec);
    expect(JSON.parse(readFileSync(rec, 'utf8'))).toMatchObject({
      status: 'halted',
      ledger: null,
      reason: expect.stringMatching(/missing/),
    });
    await c.run(
      'run',
      '--config',
      s.config,
      '--event',
      s.event,
      '--root',
      s.root,
      '--base-sha',
      'abc',
      '--out',
      rec,
    );
    expect(c.out.at(-1)).toMatch(/^halted: the run finished without changing any file/);
    expect(
      await c.run(
        'run',
        '--config',
        s.config,
        '--event',
        s.event,
        '--root',
        s.root,
        '--base-sha',
        'abc',
        '--out',
        rec,
        '--model',
        'gpt',
      ),
    ).toBe(2);
  });

  it('fails closed without a model key', async () => {
    const s = setup('fix');
    const c = cli({});
    expect(
      await c.run(
        'run',
        '--config',
        s.config,
        '--event',
        s.event,
        '--root',
        s.root,
        '--base-sha',
        'abc',
        '--out',
        join(s.dir, 'r.json'),
      ),
    ).toBe(1);
    expect(c.err[0]).toMatch(/ANTHROPIC_API_KEY is not set/);
  });

  it('parses GitHub issue events', () => {
    expect(parseEvent({ action: 'labeled', issue: { number: 1, pull_request: {} } })).toMatchObject(
      { label: '', sender: '', issue: { isPullRequest: true, body: '' } },
    );
    expect(() => parseEvent({})).toThrow(/no issue/);
  });

  it('runs checks without a shell and without secrets in the environment', async () => {
    const root = tmp();
    const runCheck = processCheckRunner(root, {
      PATH: process.env['PATH'],
      ANTHROPIC_API_KEY: 'sk-test',
      HOME: '/tmp',
    });
    const env = await runCheck(['node', '-e', 'console.log(JSON.stringify(process.env))']);
    expect(env.code).toBe(0);
    const seen = JSON.parse(env.stdout) as Record<string, string>;
    expect(seen['ANTHROPIC_API_KEY']).toBeUndefined();
    expect(seen['CI']).toBe('true');
    expect((await runCheck(['node', '-e', 'process.exit(3)'])).code).toBe(3);
    expect((await runCheck(['definitely-not-a-program-xyz'])).error).toBeTruthy();
    expect((await runCheck(['echo', '$HOME;', 'rm'])).stdout.trim()).toBe('$HOME; rm');
  });
});
