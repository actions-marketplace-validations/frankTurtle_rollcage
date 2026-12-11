import { describe, expect, it } from 'vitest';
import { demoConfig } from '../src/scenarios.js';
import { decideVerification, scoreRisk, type StepResult } from '../src/verify.js';
import { Workspace } from '../src/workspace.js';

const all = (outcome: StepResult['outcome'] = 'success'): StepResult[] => [
  { piece: 'tests', name: 'tests', outcome: 'success' },
  { piece: '04', name: 'secrets guard', outcome },
  { piece: '05', name: 'SBOM and CVE triage', outcome: 'success' },
  { piece: '06', name: 'policy gates', outcome: 'success' },
];
const low = { level: 'low' as const, score: 0, reasons: [] };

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
    });
    expect(v).toMatchObject({ passed: true, failures: [], route: 'standard-review' });
  });

  it('a seeded secret (piece 04), a vulnerable dependency (05) or a policy violation (06) blocks', () => {
    for (const piece of ['04', '05', '06']) {
      const results = all().map((r) =>
        r.piece === piece ? { ...r, outcome: 'failure' as const } : r,
      );
      const v = decideVerification(demoConfig(), { results, risk: low, changedPaths: [] });
      expect(v.passed).toBe(false);
      expect(v.failures[0]).toMatch(new RegExp(`^${piece} .*failure`));
    }
  });

  it('fails closed when a piece did not report, or was skipped or cancelled', () => {
    expect(
      decideVerification(demoConfig(), { results: all().slice(0, 2), risk: low, changedPaths: [] })
        .failures,
    ).toEqual(['05: did not report', '06: did not report']);
    expect(
      decideVerification(demoConfig(), { results: all('skipped'), risk: low, changedPaths: [] })
        .passed,
    ).toBe(false);
    expect(
      decideVerification(demoConfig(), { results: [], risk: low, changedPaths: [] }).failures,
    ).toContain('tests: did not report');
  });

  it('routes high risk and protected-path changes to a CODEOWNER', () => {
    const high = { level: 'high' as const, score: 60, reasons: ['x'] };
    expect(
      decideVerification(demoConfig(), { results: all(), risk: high, changedPaths: [] }).route,
    ).toBe('codeowner-review');
    const v = decideVerification(demoConfig(), {
      results: all(),
      risk: low,
      changedPaths: ['package.json'],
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
