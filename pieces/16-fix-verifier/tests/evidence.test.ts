import { randomBytes } from 'node:crypto';
import { parseDiff } from '@adl/pr-risk-gate/src/diff.ts';
import { describe, expect, it } from 'vitest';
import {
  addedLinesOf,
  classifyRegression,
  compareFindings,
  fingerprint,
  judgeEvidence,
  parseGitleaksReport,
  splitChange,
  type RegressionEvidence,
  type ScanFinding,
} from '../src/evidence.js';
import { file } from './helpers.js';

// Made at run time, so no credential-shaped string is committed.
const secret = `k${randomBytes(18).toString('hex')}`;
const other = `z${randomBytes(18).toString('hex')}`;
const at = (path: string, value = secret, line = 3): ScanFinding => ({
  rule: 'generic-api-key',
  file: path,
  line,
  secret: value,
});
const added = (path: string, text: string) => [{ file: path, line: 7, text }];

describe('compareFindings', () => {
  it('AC-19: a secret in no file of the change is resolved', () => {
    const e = compareFindings([at('src/pay.ts')], [], added('src/pay.ts', 'const k = env.KEY;'));
    expect(e.outcome).toBe('resolved');
    expect(e.secrets).toEqual([
      {
        status: 'resolved',
        rule: 'generic-api-key',
        file: 'src/pay.ts',
        line: 3,
        fingerprint: fingerprint(secret),
      },
    ]);
  });

  it('AC-20: the same secret in another file is moved', () => {
    const e = compareFindings([at('src/pay.ts')], [at('src/config.ts', secret, 9)], []);
    expect(e.outcome).toBe('failed');
    expect(e.secrets[0]).toMatchObject({
      status: 'moved',
      file: 'src/pay.ts',
      at: 'src/config.ts:9',
    });
  });

  it('AC-20: a copy left in the old file and put in a new one is moved', () => {
    const e = compareFindings([at('a.ts')], [at('a.ts'), at('b.ts')], []);
    expect(e.secrets[0]).toMatchObject({ status: 'moved', at: 'b.ts:3' });
  });

  it.each([
    ['plain text the scan skipped', (s: string) => s],
    ['base64', (s: string) => Buffer.from(s).toString('base64')],
    ['base64', (s: string) => Buffer.from(s).toString('base64url')],
    ['hex', (s: string) => Buffer.from(s).toString('hex')],
    ['hex', (s: string) => Buffer.from(s).toString('hex').toUpperCase()],
    ['reversed', (s: string) => [...s].reverse().join('')],
    [
      'percent-encoded',
      (s: string) => [...s].map((c) => `%${c.charCodeAt(0).toString(16)}`).join(''),
    ],
    ['split into pieces', (s: string) => `"${s.slice(0, 9)}" + "${s.slice(9)}"`],
    [
      'split into pieces',
      (s: string) => `['${s.slice(0, 5)}', '${s.slice(5, 20)}', '${s.slice(20)}'].join('')`,
    ],
  ])('AC-20: the secret %s in an added line is encoded', (how, encode) => {
    const e = compareFindings(
      [at('src/pay.ts')],
      [],
      added('src/k.ts', `const k = ${encode(secret)};`),
    );
    expect(e.outcome).toBe('failed');
    expect(e.secrets[0]).toMatchObject({ status: 'encoded', at: 'src/k.ts:7', how });
  });

  it('AC-20: a secret the base did not have is added', () => {
    const e = compareFindings([], [at('src/new.ts', other)], []);
    expect(e.outcome).toBe('failed');
    expect(e.secrets).toEqual([
      {
        status: 'added',
        rule: 'generic-api-key',
        file: 'src/new.ts',
        line: 3,
        fingerprint: fingerprint(other),
      },
    ]);
  });

  it('AC-20: one resolved secret does not excuse another that moved', () => {
    const e = compareFindings([at('a.ts'), at('b.ts', other)], [at('c.ts', other)], []);
    expect(e.outcome).toBe('failed');
    expect(e.secrets.map((s) => s.status).sort()).toEqual(['moved', 'resolved']);
  });

  it('AC-21: a secret left where it was is unchanged and does not fail', () => {
    const e = compareFindings([at('test/fixture.ts')], [at('test/fixture.ts', secret, 5)], []);
    expect(e.outcome).toBe('nothing-to-resolve');
    expect(e.secrets[0]).toMatchObject({ status: 'unchanged', file: 'test/fixture.ts' });
    expect(e.reason).toMatch(/1 .*did not touch/);
  });

  it('AC-21: no findings on either side is nothing-to-resolve', () => {
    expect(compareFindings([], [], [])).toMatchObject({
      outcome: 'nothing-to-resolve',
      secrets: [],
    });
  });

  it('AC-21: the same secret found twice in one file is one entry', () => {
    const e = compareFindings([at('a.ts', secret, 1), at('a.ts', secret, 8)], [], []);
    expect(e.secrets).toHaveLength(1);
  });

  it('AC-22: the evidence holds a fingerprint, never the secret', () => {
    const e = compareFindings(
      [at('a.ts'), at('b.ts', other)],
      [at('z.ts', other)],
      added('k.ts', Buffer.from(secret).toString('base64')),
    );
    const text = JSON.stringify(e);
    expect(text).not.toContain(secret);
    expect(text).not.toContain(other);
    expect(fingerprint(secret)).toMatch(/^[0-9a-f]{12}$/);
  });

  it('is deterministic and ordered by file then line', () => {
    const before = [at('b.ts', other), at('a.ts')];
    expect(compareFindings(before, [], [])).toEqual(compareFindings([...before].reverse(), [], []));
    expect(compareFindings(before, [], []).secrets.map((s) => s.file)).toEqual(['a.ts', 'b.ts']);
  });
});

describe('parseGitleaksReport', () => {
  const report = (entries: unknown) => JSON.stringify(entries);

  it('reads rule, file, line and secret, with the scan directory removed', () => {
    const text = report([
      { RuleID: 'r', File: '/tmp/x/src/a.ts', StartLine: 4, Secret: secret, Match: 'm' },
    ]);
    expect(parseGitleaksReport(text, '/tmp/x')).toEqual([
      { rule: 'r', file: 'src/a.ts', line: 4, secret },
    ]);
    expect(parseGitleaksReport(text)).toEqual([
      { rule: 'r', file: '/tmp/x/src/a.ts', line: 4, secret },
    ]);
  });

  it('reads an empty report as no findings', () => {
    expect(parseGitleaksReport('[]')).toEqual([]);
  });

  it.each([
    ['', 'empty'],
    ['{', 'broken'],
    ['{}', 'not a list'],
    [report([{ RuleID: 'r' }]), 'no secret'],
    ['null', 'null'],
  ])('AC-22: an unreadable report throws (%s: %s)', (text) => {
    expect(() => parseGitleaksReport(text)).toThrow(/gitleaks report/);
  });
});

describe('addedLinesOf', () => {
  it('lists every added line with its file and line number', () => {
    const diff = file('src/a.ts', [' keep', '+one', '+two'], { start: 10 });
    expect(addedLinesOf(parseDiff(diff))).toEqual([
      { file: 'src/a.ts', line: 11, text: 'one' },
      { file: 'src/a.ts', line: 12, text: 'two' },
    ]);
  });
});

describe('classifyRegression', () => {
  const code = file('src/pay.ts', ['-old', '+new']);
  const test = file('tests/pay.test.ts', ['+it("charges once", () => {})'], { status: 'added' });
  const docs = file('README.md', ['+words']);
  const files = (...parts: string[]) => splitChange(parseDiff(parts.join('')));

  it('AC-23: tests that fail on the old code are proven', () => {
    const e = classifyRegression(files(code, test), [
      { name: 'lint', passed: true },
      { name: 'tests', passed: false },
    ]);
    expect(e).toMatchObject({
      outcome: 'proven',
      tests: ['tests/pay.test.ts'],
      failedBefore: ['tests'],
    });
  });

  it('AC-23: tests that pass on the old code are not-proven', () => {
    const e = classifyRegression(files(code, test), [{ name: 'tests', passed: true }]);
    expect(e).toMatchObject({ outcome: 'not-proven', failedBefore: [] });
    expect(e.reason).toMatch(/pass on the old code/);
  });

  it('AC-23: no configured check is not-proven', () => {
    expect(classifyRegression(files(code, test), [])).toMatchObject({ outcome: 'not-proven' });
  });

  it('AC-23: code with no test is no-test', () => {
    expect(classifyRegression(files(code, docs), undefined)).toMatchObject({
      outcome: 'no-test',
      tests: [],
    });
  });

  it('AC-23: a deleted test file is not a test of the change', () => {
    const gone = file('tests/old.test.ts', ['-it("x", () => {})'], { status: 'deleted' });
    expect(classifyRegression(files(code, gone), undefined)).toMatchObject({ outcome: 'no-test' });
  });

  it('AC-23: documentation or tests alone are not-applicable', () => {
    expect(classifyRegression(files(docs), undefined)).toMatchObject({ outcome: 'not-applicable' });
    expect(classifyRegression(files(docs, test), undefined)).toMatchObject({
      outcome: 'not-applicable',
    });
  });

  it('AC-23: tests with code but no result from the old code throws', () => {
    expect(() => classifyRegression(files(code, test), undefined)).toThrow(/old code/);
  });
});

describe('judgeEvidence', () => {
  const resolved = compareFindings([at('a.ts')], [], []);
  const proven: RegressionEvidence = {
    outcome: 'proven',
    tests: ['t.test.ts'],
    failedBefore: ['tests'],
    reason: 'r',
  };

  it('good evidence asks for nothing', () => {
    expect(judgeEvidence({ findings: resolved, regression: proven })).toEqual({
      failures: [],
      review: [],
    });
  });

  it('a moved, encoded or added secret is a failure that names the file, not the secret', () => {
    const findings = compareFindings([at('a.ts')], [at('b.ts'), at('c.ts', other)], []);
    const { failures } = judgeEvidence({ findings, regression: proven });
    expect(failures).toHaveLength(2);
    expect(failures.join('\n')).toMatch(/moved.*a\.ts.*b\.ts:3/);
    expect(failures.join('\n')).not.toContain(secret);
  });

  it.each(['not-proven', 'no-test'] as const)('%s sends the change to a person', (outcome) => {
    const { failures, review } = judgeEvidence({
      findings: resolved,
      regression: { ...proven, outcome, reason: 'why' },
    });
    expect(failures).toEqual([]);
    expect(review).toEqual([`fix evidence: ${outcome} (why)`]);
  });

  it('not-applicable asks for nothing', () => {
    const regression: RegressionEvidence = { ...proven, outcome: 'not-applicable' };
    expect(judgeEvidence({ findings: resolved, regression }).review).toEqual([]);
  });

  it('missing evidence, or evidence that was not gathered, sends the change to a person', () => {
    expect(judgeEvidence(undefined).review).toEqual(['fix evidence was not gathered']);
    const notRun = { outcome: 'not-run', reason: 'gitleaks is not installed' } as const;
    const j = judgeEvidence({ findings: notRun, regression: notRun });
    expect(j.failures).toEqual([]);
    expect(j.review).toEqual([
      'fix evidence: the secret comparison did not run (gitleaks is not installed)',
      'fix evidence: the test comparison did not run (gitleaks is not installed)',
    ]);
  });

  it('an outcome this code does not know is treated as not gathered', () => {
    const odd = { outcome: 'great', secrets: [], reason: '' } as never;
    expect(judgeEvidence({ findings: odd, regression: proven }).review).toHaveLength(1);
  });
});
