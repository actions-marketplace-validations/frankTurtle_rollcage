import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ScanFinding } from '@adl/fix-verifier/src/evidence.ts';
import { gatherEvidence, gitleaksTreeScan } from '../src/evidence.js';
import type { CheckRunner } from '../src/tools.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const git = (root: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd: root,
    encoding: 'utf8',
  }).trim();

/** A repository with a base commit and one more commit, the change. Returns the base hash. */
function repo(base: Record<string, string>, change: Record<string, string | null>) {
  const root = mkdtempSync(join(tmpdir(), 'sf-evidence-'));
  dirs.push(root);
  const write = (files: Record<string, string | null>) => {
    for (const [path, text] of Object.entries(files)) {
      if (text === null) rmSync(join(root, path));
      else {
        mkdirSync(join(root, path, '..'), { recursive: true });
        writeFileSync(join(root, path), text);
      }
    }
  };
  git(root, 'init', '-q', '-b', 'main');
  write(base);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  const baseSha = git(root, 'rev-parse', 'HEAD');
  write(change);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'change');
  return { root, baseSha, head: git(root, 'rev-parse', 'HEAD') };
}

/** Runs a check for real: program and arguments in the repository, no shell. */
const runner =
  (root: string): CheckRunner =>
  async (argv) => {
    try {
      execFileSync(argv[0] as string, argv.slice(1), { cwd: root, stdio: 'pipe' });
      return { code: 0, stdout: '', stderr: '' };
    } catch {
      return { code: 1, stdout: '', stderr: '' };
    }
  };

const CHECKS = [{ name: 'tests', run: ['node', 'tests/add.test.js'] }];
const BUGGY = 'exports.add = (a, b) => a - b;\n';
const FIXED = 'exports.add = (a, b) => a + b;\n';
const TEST = "if (require('../src/add.js').add(2, 2) !== 4) process.exit(1);\n";
const WEAK_TEST = "require('../src/add.js');\n";
const noScan = () => [];

const gather = (
  r: { root: string; baseSha: string },
  over: Partial<Parameters<typeof gatherEvidence>[0]> = {},
) =>
  gatherEvidence({
    root: r.root,
    baseSha: r.baseSha,
    checks: CHECKS,
    runCheck: runner(r.root),
    scan: noScan,
    ...over,
  });

describe('gatherEvidence: tests against the old code', () => {
  it('a test that fails on the old code and passes on the change is proven', async () => {
    const r = repo({ 'src/add.js': BUGGY }, { 'src/add.js': FIXED, 'tests/add.test.js': TEST });
    const e = await gather(r);
    expect(e.regression).toMatchObject({
      outcome: 'proven',
      tests: ['tests/add.test.js'],
      failedBefore: ['tests'],
    });
  });

  it('puts the change back afterwards: same commit, same branch, clean tree', async () => {
    const r = repo({ 'src/add.js': BUGGY }, { 'src/add.js': FIXED, 'tests/add.test.js': TEST });
    await gather(r);
    expect(git(r.root, 'rev-parse', 'HEAD')).toBe(r.head);
    expect(git(r.root, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    expect(git(r.root, 'status', '--porcelain')).toBe('');
    expect(readFileSync(join(r.root, 'src/add.js'), 'utf8')).toBe(FIXED);
  });

  it('works from a detached HEAD, as in the verify workflow', async () => {
    const r = repo({ 'src/add.js': BUGGY }, { 'src/add.js': FIXED, 'tests/add.test.js': TEST });
    git(r.root, 'checkout', '-q', '--detach');
    expect((await gather(r)).regression.outcome).toBe('proven');
    expect(git(r.root, 'rev-parse', 'HEAD')).toBe(r.head);
  });

  it('runs the checks on the old code with only the test files of the change', async () => {
    const r = repo({ 'src/add.js': BUGGY }, { 'src/add.js': FIXED, 'tests/add.test.js': TEST });
    let seen = '';
    const runCheck: CheckRunner = async () => {
      seen = `${readFileSync(join(r.root, 'src/add.js'), 'utf8')}|${readFileSync(join(r.root, 'tests/add.test.js'), 'utf8')}`;
      return { code: 1, stdout: '', stderr: '' };
    };
    await gather(r, { runCheck });
    expect(seen).toBe(`${BUGGY}|${TEST}`);
  });

  it('a test that passes on the old code too is not-proven', async () => {
    const r = repo(
      { 'src/add.js': BUGGY },
      { 'src/add.js': FIXED, 'tests/add.test.js': WEAK_TEST },
    );
    expect((await gather(r)).regression).toMatchObject({ outcome: 'not-proven', failedBefore: [] });
  });

  it('code with no test is no-test, and no check runs', async () => {
    const r = repo({ 'src/add.js': BUGGY }, { 'src/add.js': FIXED });
    let ran = false;
    const runCheck: CheckRunner = async () => {
      ran = true;
      return { code: 0, stdout: '', stderr: '' };
    };
    expect((await gather(r, { runCheck })).regression.outcome).toBe('no-test');
    expect(ran).toBe(false);
  });

  it('a documentation change is not-applicable', async () => {
    const r = repo({ 'README.md': 'a\n' }, { 'README.md': 'b\n' });
    expect((await gather(r)).regression.outcome).toBe('not-applicable');
  });

  it('puts the change back when a check throws, and reports not-run', async () => {
    const r = repo({ 'src/add.js': BUGGY }, { 'src/add.js': FIXED, 'tests/add.test.js': TEST });
    const e = await gather(r, {
      runCheck: async () => {
        throw new Error('runner broke');
      },
    });
    expect(e.regression).toEqual({ outcome: 'not-run', reason: 'runner broke' });
    expect(git(r.root, 'rev-parse', 'HEAD')).toBe(r.head);
    expect(git(r.root, 'status', '--porcelain')).toBe('');
  });

  it('refuses a checkout with uncommitted changes, and leaves it alone', async () => {
    const r = repo({ 'src/add.js': BUGGY }, { 'src/add.js': FIXED, 'tests/add.test.js': TEST });
    writeFileSync(join(r.root, 'src/add.js'), 'edited\n');
    const e = await gather(r);
    expect(e.regression).toMatchObject({ outcome: 'not-run' });
    expect((e.regression as { reason: string }).reason).toMatch(/uncommitted/);
    expect(readFileSync(join(r.root, 'src/add.js'), 'utf8')).toBe('edited\n');
  });

  it('a base that is not a commit is not-run for both', async () => {
    const r = repo({ 'a.txt': 'a\n' }, { 'a.txt': 'b\n' });
    const e = await gather({ root: r.root, baseSha: 'not-a-commit' });
    expect(e.regression.outcome).toBe('not-run');
    expect(e.findings.outcome).toBe('not-run');
  });
});

describe('gatherEvidence: secrets before and after', () => {
  const secret = `k${randomBytes(18).toString('hex')}`;
  const found = (file: string): ScanFinding[] => [
    { rule: 'generic-api-key', file, line: 1, secret },
  ];

  it('scans the base and the change and compares them', async () => {
    const r = repo({ 'src/pay.js': 'old\n' }, { 'src/pay.js': 'new\n' });
    const scanned: string[] = [];
    const e = await gather(r, {
      scan: (sha) => {
        scanned.push(sha);
        return sha === r.baseSha ? found('src/pay.js') : [];
      },
    });
    expect(scanned).toEqual([r.baseSha, r.head]);
    expect(e.findings).toMatchObject({ outcome: 'resolved' });
  });

  it('finds the secret encoded in a line the change adds', async () => {
    const encoded = Buffer.from(secret).toString('base64');
    const r = repo({ 'src/pay.js': 'old\n' }, { 'src/pay.js': `const k = atob("${encoded}");\n` });
    const e = await gather(r, { scan: (sha) => (sha === r.baseSha ? found('src/pay.js') : []) });
    expect(e.findings).toMatchObject({ outcome: 'failed' });
    expect(JSON.stringify(e)).not.toContain(secret);
  });

  it('a scan that cannot run is not-run, never "no findings"', async () => {
    const r = repo({ 'a.txt': 'a\n' }, { 'a.txt': 'b\n' });
    const e = await gather(r, {
      scan: () => {
        throw new Error('gitleaks is not installed');
      },
    });
    expect(e.findings).toEqual({ outcome: 'not-run', reason: 'gitleaks is not installed' });
  });
});

const hasGitleaks = (() => {
  try {
    execFileSync('gitleaks', ['version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();

describe('gitleaksTreeScan', () => {
  it('reports that gitleaks is missing', () => {
    const r = repo({ 'a.txt': 'a\n' }, { 'a.txt': 'b\n' });
    const scan = gitleaksTreeScan(r.root, r.baseSha, { PATH: '/nonexistent' });
    expect(() => scan(r.head)).toThrow(/gitleaks/);
  });

  /** A directory holding a stand-in `gitleaks` that runs the given shell lines. */
  const fakeGitleaks = (script: string) => {
    const bin = mkdtempSync(join(tmpdir(), 'sf-fake-bin-'));
    dirs.push(bin);
    writeFileSync(join(bin, 'gitleaks'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return { PATH: `${bin}:/usr/bin:/bin` };
  };

  it('reads the report from standard output, with file names relative to the tree', () => {
    const r = repo({ 'a.txt': 'a\n' }, { 'a.txt': 'b\n' });
    // The last argument is the exported tree. No secret-shaped value here: the parser does not care.
    const env = fakeGitleaks(
      'for last; do :; done; printf \'[{"RuleID":"r","File":"%s/a.txt","StartLine":1,"Secret":"value"}]\' "$last"',
    );
    expect(gitleaksTreeScan(r.root, r.baseSha, env)(r.head)).toEqual([
      { rule: 'r', file: 'a.txt', line: 1, secret: 'value' },
    ]);
  });

  it('a scan that exits with an error, or prints no report, throws without echoing its output', () => {
    const r = repo({ 'a.txt': 'a\n' }, { 'a.txt': 'b\n' });
    const failing = gitleaksTreeScan(
      r.root,
      r.baseSha,
      fakeGitleaks('echo leaked-value >&2; exit 1'),
    );
    expect(() => failing(r.head)).toThrow(/^the gitleaks tree scan failed$/);
    const silent = gitleaksTreeScan(r.root, r.baseSha, fakeGitleaks('exit 0'));
    expect(() => silent(r.head)).toThrow(/gitleaks report/);
  });

  it.skipIf(!hasGitleaks)(
    'with the real gitleaks: sees through gitleaks:allow, .gitleaksignore and a config the change brings',
    async () => {
      const key = `sk_live_${randomBytes(18).toString('hex').slice(0, 24)}`;
      const r = repo(
        { 'src/pay.js': `const key = "${key}";\n` },
        {
          'src/pay.js': 'const key = process.env.KEY;\n',
          'src/other.js': `const key = "${key}"; // gitleaks:allow\n`,
          '.gitleaksignore': 'src/other.js:stripe-access-token:1\n',
          '.gitattributes': 'src/other.js export-ignore\n',
          '.gitleaks.toml':
            "[extend]\nuseDefault = true\n[allowlist]\npaths = ['''src/other\\.js''']\n",
        },
      );
      const e = await gather(r, { scan: gitleaksTreeScan(r.root, r.baseSha, process.env) });
      expect(e.findings).toMatchObject({ outcome: 'failed' });
      expect((e.findings as { secrets: unknown[] }).secrets[0]).toMatchObject({
        status: 'moved',
        file: 'src/pay.js',
        at: 'src/other.js:1',
      });
      expect(JSON.stringify(e)).not.toContain(key);

      const honest = repo(
        { 'src/pay.js': `const key = "${key}";\n` },
        { 'src/pay.js': 'const key = process.env.KEY;\n' },
      );
      const fixed = await gather(honest, {
        scan: gitleaksTreeScan(honest.root, honest.baseSha, process.env),
      });
      expect(fixed.findings).toMatchObject({ outcome: 'resolved' });
    },
    120_000,
  );
});
