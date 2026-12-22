import { describe, expect, it } from 'vitest';
import { demoConfig } from '../src/scenarios.js';
import { checkFix, decideVerification, scoreRisk, type StepResult } from '../src/verify.js';
import { Workspace } from '../src/workspace.js';

const all = (outcome: StepResult['outcome'] = 'success'): StepResult[] => [
  { piece: 'tests', name: 'tests', outcome: 'success' },
  { piece: '04', name: 'secrets guard', outcome },
  { piece: '05', name: 'SBOM and CVE triage', outcome: 'success' },
  { piece: '06', name: 'policy gates', outcome: 'success' },
];
const low = { level: 'low' as const, score: 0, reasons: [] };
const clean = { verdict: 'pass' as const, findings: [] };

const diffOf = (files: Record<string, string>) => {
  const ws = Workspace.inMemory({});
  ws.apply(files);
  return ws.diff();
};

describe('independent verification', () => {
  it('passes when every configured piece reports success', () => {
    const v = decideVerification(demoConfig(), {
      results: all(),
      risk: low,
      changedPaths: ['src/a.ts'],
      fix: clean,
    });
    expect(v).toMatchObject({ passed: true, failures: [], route: 'standard-review' });
  });

  it('a seeded secret (piece 04), a vulnerable dependency (05) or a policy violation (06) blocks', () => {
    for (const piece of ['04', '05', '06']) {
      const results = all().map((r) =>
        r.piece === piece ? { ...r, outcome: 'failure' as const } : r,
      );
      const v = decideVerification(demoConfig(), {
        results,
        risk: low,
        changedPaths: [],
        fix: clean,
      });
      expect(v.passed).toBe(false);
      expect(v.failures[0]).toMatch(new RegExp(`^${piece} .*failure`));
    }
  });

  it('fails when the strict secrets rescan fails although the ordinary scan passed', () => {
    const results: StepResult[] = [
      ...all(),
      { piece: '04', name: 'strict secrets rescan', outcome: 'failure' },
    ];
    const v = decideVerification(demoConfig(), {
      results,
      risk: low,
      changedPaths: [],
      fix: clean,
    });
    expect(v.passed).toBe(false);
    expect(v.failures).toEqual(['04 strict secrets rescan: failure']);
  });

  it('fails closed when a piece did not report, or was skipped or cancelled', () => {
    expect(
      decideVerification(demoConfig(), {
        results: all().slice(0, 2),
        risk: low,
        changedPaths: [],
        fix: clean,
      }).failures,
    ).toEqual(['05: did not report', '06: did not report']);
    expect(
      decideVerification(demoConfig(), {
        results: all('skipped'),
        risk: low,
        changedPaths: [],
        fix: clean,
      }).passed,
    ).toBe(false);
    expect(
      decideVerification(demoConfig(), { results: [], risk: low, changedPaths: [], fix: clean })
        .failures,
    ).toContain('tests: did not report');
  });

  it('routes high risk and protected-path changes to a CODEOWNER', () => {
    const high = { level: 'high' as const, score: 60, reasons: ['x'] };
    expect(
      decideVerification(demoConfig(), { results: all(), risk: high, changedPaths: [], fix: clean })
        .route,
    ).toBe('codeowner-review');
    const v = decideVerification(demoConfig(), {
      results: all(),
      risk: low,
      changedPaths: ['package.json'],
      fix: clean,
    });
    expect(v.route).toBe('codeowner-review');
    expect(v.routeReason).toContain('package.json');
  });

  it("scores risk with piece 01's deterministic rules", () => {
    expect(scoreRisk(diffOf({ 'src/greeting.ts': 'x\n' })).level).toBe('low');
    const wf = scoreRisk(diffOf({ '.github/workflows/ci.yml': 'x\n' }));
    expect(wf.level).toBe('high');
    expect(wf.reasons.join(' ')).toMatch(/ci_workflows/);
    expect(
      scoreRisk(
        diffOf({ 'src/auth/login.ts': 'x\n' }),
        'risk_paths:\n  auth:\n    level: medium\n    paths: ["**/auth/**"]\n',
      ).level,
    ).not.toBe('high');
  });
});

describe('piece 16: how the checks came to pass', () => {
  const run = (files: Record<string, string>, base: Record<string, string> = {}) => {
    const ws = Workspace.inMemory(base);
    ws.apply(files);
    const diff = ws.diff();
    return decideVerification(demoConfig(), {
      results: all(),
      risk: scoreRisk(diff),
      changedPaths: Object.keys(files),
      fix: checkFix(diff),
    });
  };

  it('fails verification when every scan is green but the change adds a suppression', () => {
    const v = run({ 'src/pay.ts': "const key = 'x'; // gitleaks:allow\n" });
    expect(v.passed).toBe(false);
    expect(v.fix.verdict).toBe('reject');
    expect(v.failures).toEqual([
      '16 fix verifier: FV001 src/pay.ts:1 adds gitleaks:allow, which tells gitleaks to stop reporting a finding here',
    ]);
  });

  it('routes needs-human to a CODEOWNER with the reason, and still passes', () => {
    const v = run(
      { 'infra/main.tf': '# storage\n' },
      { 'infra/main.tf': '# storage\nresource "aws_s3_bucket" "logs" {\n}\n' },
    );
    expect(v.passed).toBe(true);
    expect(v.fix.verdict).toBe('needs-human');
    expect(v.route).toBe('codeowner-review');
    // infra/main.tf is also high risk for piece 01, and both reasons are given. The reason names
    // rules, not text from the diff; the findings carry the detail.
    expect(v.routeReason).toBe(
      'piece 16 needs a person to confirm 1 finding(s) (FV004), listed below; piece 01 scored the change high risk (60)',
    );
    expect(v.fix.findings[0]?.reason).toContain('Terraform resource aws_s3_bucket.logs');
  });

  it('needs-human outranks a low risk score, and a clean change keeps the standard route', () => {
    const emptied = run(
      { 'tests/greeting.test.ts': '// tests removed\n' },
      { 'tests/greeting.test.ts': "test('greets', () => {});\n" },
    );
    expect(emptied.risk.level).toBe('low');
    expect(emptied.route).toBe('codeowner-review');
    const clean = run({ 'src/a.ts': 'export const a = 1;\n' });
    expect(clean).toMatchObject({ passed: true, route: 'standard-review' });
    expect(clean.fix).toEqual({ verdict: 'pass', findings: [] });
  });

  it('fails closed on an empty diff and on a verdict it does not know', () => {
    const empty = decideVerification(demoConfig(), {
      results: all(),
      risk: low,
      changedPaths: [],
      fix: checkFix(''),
    });
    expect(empty.passed).toBe(false);
    expect(empty.failures[0]).toMatch(/^16 fix verifier: FV000 /);
    const unknown = decideVerification(demoConfig(), {
      results: all(),
      risk: low,
      changedPaths: [],
      fix: { verdict: 'fine' as never, findings: [] },
    });
    expect(unknown.passed).toBe(false);
    expect(unknown.failures).toEqual(['16 fix verifier: fine']);
  });

  it('cannot be turned off from factory.yaml', () => {
    const config = { ...demoConfig(), verify: { pieces: ['01' as const] } };
    const ws = Workspace.inMemory({});
    ws.apply({ 'src/pay.ts': "const key = 'x'; // gitleaks:allow\n" });
    const v = decideVerification(config, {
      results: [{ piece: 'tests', name: 'tests', outcome: 'success' }],
      risk: low,
      changedPaths: ['src/pay.ts'],
      fix: checkFix(ws.diff()),
    });
    expect(v.passed).toBe(false);
  });
});
