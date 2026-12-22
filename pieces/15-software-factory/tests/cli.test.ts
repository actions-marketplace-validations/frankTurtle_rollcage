import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { FakeLlm } from '@adl/shared';
import { describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { checkCommand, main, parseEvent, processCheckRunner, type CliIo } from '../src/cli.js';
import type { LlmClient } from '@adl/shared';
import { modelProvider } from '../src/provider.js';

const claudeProvider = (llm: LlmClient, options?: { model?: string; maxTokens?: number }) =>
  modelProvider(llm, 'claude', options);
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

/** A CLI whose checks really run, through processCheckRunner. */
const real = (env: Record<string, string | undefined>) =>
  cli(env, { runCheck: (root) => processCheckRunner(root, env) });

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
      ['tests', '04', '04-strict', '05', '06'].map((piece) => ({
        piece,
        name: piece,
        outcome: 'success',
      })),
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

    // Every check green, but the change silences the scanner: piece 16 fails the verification and
    // its finding is in verification.json.
    const cheat = Workspace.inMemory(DEMO_REPO);
    cheat.apply({ 'src/greeting.ts': "export const key = 'x'; // gitleaks:allow\n" });
    const cheatPatch = s.f('cheat.patch', cheat.diff());
    const before = c.out.length;
    expect(
      await c.run(
        'verify',
        '--config',
        s.config,
        '--results',
        results,
        '--diff',
        cheatPatch,
        '--out',
        ver,
      ),
    ).toBe(1);
    expect(c.out.slice(before).join('\n')).toMatch(
      /failed: 16 fix verifier: FV001 src\/greeting\.ts:1/,
    );
    expect(JSON.parse(readFileSync(ver, 'utf8'))).toMatchObject({
      passed: false,
      fix: { verdict: 'reject', findings: [{ rule: 'FV001', file: 'src/greeting.ts', line: 1 }] },
    });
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

  it('wraps a check in sudo as FACTORY_CHECK_USER, with its own HOME and TMPDIR and no secrets', () => {
    const env = {
      PATH: '/usr/bin',
      HOME: '/home/runner',
      RUNNER_TEMP: '/home/runner/work/_temp',
      ANTHROPIC_API_KEY: 'sk-test',
      ANTHROPIC_API_KEY_FILE: '/home/runner/work/_temp/factory-model-key',
    };
    expect(checkCommand(['pnpm', 'test'], env)).toEqual({
      file: 'pnpm',
      args: ['test'],
      env: {
        CI: 'true',
        PATH: '/usr/bin',
        HOME: '/home/runner',
        RUNNER_TEMP: '/home/runner/work/_temp',
      },
    });
    expect(checkCommand(['pnpm', 'test'], { ...env, FACTORY_CHECK_USER: 'factory-check' })).toEqual(
      {
        file: 'sudo',
        args: [
          '-n',
          '-u',
          'factory-check',
          '--',
          'env',
          '-i',
          'CI=true',
          'PATH=/usr/bin',
          'HOME=/home/factory-check',
          'TMPDIR=/home/factory-check/tmp',
          'pnpm',
          'test',
        ],
        env: { PATH: '/usr/bin' },
      },
    );
    expect(() => checkCommand(['x'], { FACTORY_CHECK_USER: '-u root' })).toThrow(/not a user name/);
  });

  it('refuses to store a record that contains the model key, and stores why instead', async () => {
    const s = setup('fix');
    const key = `canary-${'k'.repeat(24)}`;
    const keyFile = s.f('key', key);
    const leak = Buffer.from(`k=${key}`).toString('base64');
    const c = cli(
      { ANTHROPIC_API_KEY_FILE: keyFile },
      {
        provider: () =>
          claudeProvider(
            new FakeLlm([
              JSON.stringify({
                say: 'writing',
                tool_calls: [{ name: 'write_file', args: { path: 'src/x.ts', content: leak } }],
              }),
              JSON.stringify({ say: 'done', tool_calls: [] }),
            ]),
          ),
      },
    );
    const rec = join(s.dir, 'record.json');
    const args = ['--config', s.config, '--event', s.event, '--root', s.root];
    expect(await c.run('run', ...args, '--base-sha', 'abc', '--out', rec)).toBe(1);
    const stored = readFileSync(rec, 'utf8');
    expect(stored).not.toContain(leak);
    expect(JSON.parse(stored)).toMatchObject({
      status: 'halted',
      changes: {},
      ledger: null,
      reason: 'the run record was not stored: the record contains the model key',
    });
    expect(c.out.at(-1)).toMatch(/^halted: the run record was not stored/);
  });

  it.skipIf(process.platform !== 'linux')(
    'sandbox-check finds the key in a same-user process environment, and passes when it is not there',
    async () => {
      const root = tmp();
      const key = `canary-${Date.now()}`;
      // A sibling process holding the key in its environment, as the agent's parents used to.
      const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], {
        env: { CANARY: key },
      });
      try {
        await new Promise((r) => setTimeout(r, 200));
        const env = { PATH: process.env['PATH'], ANTHROPIC_API_KEY: key };
        const exposed = real(env);
        expect(await exposed.run('sandbox-check', '--root', root)).toBe(1);
        expect(exposed.out.join('\n')).toMatch(
          /the key is visible in \/proc\/\d+\/environ \(\S+, CANARY\)/,
        );
        expect(exposed.out.at(-1)).toBe('sandbox-check: NOT isolated');
      } finally {
        holder.kill();
      }
      const keyFile = join(root, 'key');
      writeFileSync(keyFile, `other-${Date.now()}`, { mode: 0o600 });
      const clean = real({ PATH: process.env['PATH'], ANTHROPIC_API_KEY_FILE: keyFile });
      const code = await clean.run('sandbox-check', '--root', root);
      // As the same user the key is gone from the file and from every environment; only sudo can
      // still fail the check, on a machine where this user has passwordless sudo.
      expect(clean.out.join('\n')).not.toMatch(/visible|key file/);
      expect(code === 0 || clean.out.join('\n').includes('the check can use sudo')).toBe(true);
    },
  );
});

describe('cli: fix evidence', () => {
  const git = (root: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: root,
      encoding: 'utf8',
    }).trim();

  /** The demo repository as a git checkout whose last commit fixes the code and adds a test. */
  function committed() {
    const s = setup('fix');
    git(s.root, 'init', '-q', '-b', 'main');
    git(s.root, 'add', '-A');
    git(s.root, 'commit', '-q', '-m', 'base');
    const base = git(s.root, 'rev-parse', 'HEAD');
    writeFileSync(join(s.root, 'src/greeting.ts'), 'export const greet = () => "fixed";\n');
    const test = join(s.root, 'tests/greeting.test.ts');
    writeFileSync(
      test,
      `${readFileSync(test, 'utf8')}\nit('greets', () => expect(greet('')).toBe('fixed'));\n`,
    );
    git(s.root, 'add', '-A');
    git(s.root, 'commit', '-q', '-m', 'change');
    return { ...s, base, patch: s.f('change.patch', `${git(s.root, 'diff', base, 'HEAD')}\n`) };
  }
  const results = [
    { piece: 'tests', name: 'tests', outcome: 'success' },
    { piece: '04', name: 'secrets guard', outcome: 'success' },
    { piece: '04-strict', name: 'secrets rescan, suppressions off', outcome: 'success' },
    { piece: '05', name: 'sbom', outcome: 'success' },
    { piece: '06', name: 'policy', outcome: 'success' },
  ];

  it('evidence writes both halves, and verify reads them', async () => {
    const s = committed();
    const out = join(s.dir, 'evidence.json');
    const ver = join(s.dir, 'verification.json');
    // The checks fail on the old code: the change's test shows the fix.
    const c = cli(
      {},
      { runCheck: () => async () => ({ code: 1, stdout: '', stderr: '' }), scan: () => () => [] },
    );
    expect(
      await c.run(
        'evidence',
        '--config',
        s.config,
        '--root',
        s.root,
        '--base-sha',
        s.base,
        '--out',
        out,
      ),
    ).toBe(0);
    expect(c.out.join('\n')).toContain('secrets before and after: nothing-to-resolve');
    expect(c.out.join('\n')).toContain('tests on the old code: proven');
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({
      findings: { outcome: 'nothing-to-resolve' },
      regression: { outcome: 'proven', tests: ['tests/greeting.test.ts'] },
    });
    const args = [
      'verify',
      '--config',
      s.config,
      '--results',
      s.f('r.json', results),
      '--diff',
      s.patch,
    ];
    expect(await c.run(...args, '--evidence', out, '--out', ver)).toBe(0);
    expect(JSON.parse(readFileSync(ver, 'utf8'))).toMatchObject({
      passed: true,
      route: 'standard-review',
      evidence: { regression: { outcome: 'proven' } },
    });
  });

  it('verify without evidence, or with an unreadable file, sends the change to a code owner', async () => {
    const s = committed();
    const ver = join(s.dir, 'verification.json');
    const c = cli();
    const args = [
      'verify',
      '--config',
      s.config,
      '--results',
      s.f('r.json', results),
      '--diff',
      s.patch,
    ];
    for (const extra of [
      [],
      ['--evidence', join(s.dir, 'missing.json')],
      ['--evidence', s.f('bad.json', '{"findings":1}')],
    ]) {
      expect(await c.run(...args, ...extra, '--out', ver)).toBe(0);
      expect(JSON.parse(readFileSync(ver, 'utf8'))).toMatchObject({
        passed: true,
        route: 'codeowner-review',
        routeReason: 'fix evidence was not gathered',
      });
    }
  });

  it('a secret that only moved fails verify, and the secret is in no output', async () => {
    const s = committed();
    const out = join(s.dir, 'evidence.json');
    const ver = join(s.dir, 'verification.json');
    const secret = `k${'0123456789abcdef'.repeat(2)}`;
    const c = cli(
      {},
      {
        runCheck: () => async () => ({ code: 1, stdout: '', stderr: '' }),
        scan: (_root, base) => (sha) => [
          {
            rule: 'generic-api-key',
            file: sha === base ? 'src/greeting.ts' : 'src/config.ts',
            line: 2,
            secret,
          },
        ],
      },
    );
    await c.run(
      'evidence',
      '--config',
      s.config,
      '--root',
      s.root,
      '--base-sha',
      s.base,
      '--out',
      out,
    );
    expect(
      await c.run(
        'verify',
        '--config',
        s.config,
        '--results',
        s.f('r.json', results),
        '--diff',
        s.patch,
        '--evidence',
        out,
        '--out',
        ver,
      ),
    ).toBe(1);
    expect(c.out.join('\n')).toMatch(
      /failed: fix evidence: secret [0-9a-f]{12} \(generic-api-key\) moved from src\/greeting\.ts:2 to src\/config\.ts:2/,
    );
    expect(
      `${c.out.join('\n')}${readFileSync(out, 'utf8')}${readFileSync(ver, 'utf8')}`,
    ).not.toContain(secret);
  });

  it('without gitleaks the secret half is not-run, and the command still succeeds', async () => {
    const s = committed();
    const out = join(s.dir, 'evidence.json');
    const c = cli({ PATH: '/nonexistent' });
    expect(
      await c.run(
        'evidence',
        '--config',
        s.config,
        '--root',
        s.root,
        '--base-sha',
        s.base,
        '--out',
        out,
      ),
    ).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf8')).findings).toEqual({
      outcome: 'not-run',
      reason: 'gitleaks is not installed',
    });
  });

  it('evidence needs its options', async () => {
    const c = cli();
    expect(await c.run('evidence', '--config', 'x')).not.toBe(0);
  });
});
