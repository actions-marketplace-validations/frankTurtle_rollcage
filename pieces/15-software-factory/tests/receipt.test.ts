import { describe, expect, it } from 'vitest';
import { buildPredicate, buildStatement, checkReceipt, PREDICATE_TYPE } from '../src/receipt.js';
import { renderSummary } from '../src/summary.js';
import { checkFix, decideVerification } from '../src/verify.js';
import type { Evidence } from '@adl/fix-verifier/src/evidence.ts';
import { GOOD_EVIDENCE, demoConfig } from '../src/scenarios.js';
import { must, resumeScenario, runScenario } from './helpers.js';

const clean = { verdict: 'pass' as const, findings: [] };
const verification = (
  passed = true,
  fix: ReturnType<typeof checkFix> = clean,
  evidence: Evidence | null = GOOD_EVIDENCE,
) =>
  decideVerification(demoConfig(), {
    results: ['tests', '04', '04-strict', '05', '06'].map((piece) => ({
      piece,
      name: piece,
      outcome: passed ? 'success' : 'failure',
    })),
    risk: { level: 'low', score: 0, reasons: [] },
    changedPaths: ['src/greeting.ts'],
    fix,
    evidence: evidence ?? undefined,
  });
const SBOM = '{"bomFormat":"CycloneDX"}';

describe('receipt', () => {
  it('binds the patch, the ledger, the verification and the SBOM, and checks out', async () => {
    const { record, workspace } = await runScenario('fix');
    const patch = workspace.diff();
    const statement = buildStatement(patch, buildPredicate(record, verification(), SBOM));
    expect(statement.predicateType).toBe(PREDICATE_TYPE);
    expect(statement.subject[0]?.name).toBe('factory-42.patch');
    expect(checkReceipt(statement, { patch, ledger: must(record.ledger), sbomText: SBOM })).toEqual(
      {
        ok: true,
        problems: [],
      },
    );
  });

  it('reports every mismatch', async () => {
    const { record, workspace } = await runScenario('fix');
    const statement = buildStatement(
      workspace.diff(),
      buildPredicate(record, verification(false), null),
    );
    const other = must((await runScenario('budget')).record.ledger);
    const tampered = { ...other, entries: other.entries.slice(2) };
    const check = checkReceipt(
      { ...statement, _type: 'x', predicateType: 'y' },
      { patch: 'different', ledger: tampered, sbomText: SBOM },
    );
    expect(check.problems).toEqual([
      'not an in-toto v1 statement',
      'not a software-factory receipt',
      'the patch does not match the receipt subject',
      'the ledger does not match the digest in the receipt',
      'the ledger does not replay',
      'the receipt records a failed verification',
      'the SBOM does not match the digest in the receipt',
    ]);
  });

  it('carries the fix verifier verdict and findings, and flags a rejected change', async () => {
    const { record, workspace } = await runScenario('fix');
    const patch = workspace.diff();
    const needsHuman = checkFix(
      'diff --git a/.gitleaksignore b/.gitleaksignore\nnew file mode 100644\n--- /dev/null\n+++ b/.gitleaksignore\n@@ -0,0 +1 @@\n+src/a.ts:rule:1\n',
    );
    const predicate = buildPredicate(record, verification(true, needsHuman), SBOM);
    expect(predicate.verification.fixVerifier).toMatchObject({
      verdict: 'needs-human',
      findings: [{ rule: 'FV003', file: '.gitleaksignore' }],
    });
    expect(predicate.verification.route).toBe('codeowner-review');
    expect(buildPredicate(record, verification(), SBOM).verification.fixVerifier).toEqual(clean);

    // A rejected change fails verification, which the receipt check already refuses.
    const rejected = buildStatement(
      patch,
      buildPredicate(record, verification(true, checkFix('')), SBOM),
    );
    expect(rejected.predicate.verification.fixVerifier.verdict).toBe('reject');
    expect(
      checkReceipt(rejected, { patch, ledger: must(record.ledger), sbomText: SBOM }).problems,
    ).toEqual(['the receipt records a failed verification']);
  });

  it('is only issued for a completed run, and records human decisions', async () => {
    const { record } = await runScenario('dependency');
    expect(() => buildPredicate(record, verification(), null)).toThrow(/suspended/);
    const { record: after } = await resumeScenario('dependency', record, true);
    expect(buildPredicate(after, verification(), null).ledger.decisions).toEqual([
      { approved: true, by: 'bear' },
    ]);
  });
});

describe('summary', () => {
  it('describes a completed run with its verification, quoting model text', async () => {
    const { record } = await runScenario('fix');
    const text = renderSummary({ ...record, reason: 'done ``` sneaky' }, verification(false));
    expect(text).toContain('completed');
    expect(text).toContain('Independent verification: failed');
    expect(text).toContain("done ''' sneaky");
    expect(text).toContain('- 16 fix verifier: pass');
    const flagged = renderSummary(
      record,
      verification(
        true,
        checkFix(
          'diff --git a/src/a`b.ts b/src/a`b.ts\n--- a/src/a`b.ts\n+++ b/src/a`b.ts\n@@ -1 +1,2 @@\n a\n+k(); // gitleaks:allow\n',
        ),
      ),
    );
    expect(flagged).toContain('Independent verification: failed');
    expect(flagged).toContain('- 16 fix verifier: reject');
    expect(flagged).toContain("  - reject FV001 `src/a'b.ts:2`: `adds gitleaks:allow");
    // Text from the diff is quoted wherever it appears, and a long list is cut.
    expect(flagged).toContain("- Failed: `16 fix verifier: FV001 src/a'b.ts:2 adds gitleaks:allow");
    const many = Array.from({ length: 60 }, (_, i) => `+it.skip('t${i}', () => {});`).join('\n');
    const long = renderSummary(
      record,
      verification(
        true,
        checkFix(
          `diff --git a/tests/a.test.ts b/tests/a.test.ts\n--- a/tests/a.test.ts\n+++ b/tests/a.test.ts\n@@ -1 +1,61 @@\n a\n${many}\n`,
        ),
      ),
    );
    expect(long).toContain('listed below');
    expect(long.match(/needs-human FV006/g)).toHaveLength(50);
    expect(long).toContain('  - and 10 more, in verification.json');
    expect(text).not.toContain('cannot approve or merge');
    expect(renderSummary(record)).toContain('cannot approve or merge');
    expect(renderSummary(record, verification(true))).toContain('cannot approve or merge');
  });

  it('describes suspended, decided and refused runs, and caps its length', async () => {
    const { record } = await runScenario('injection');
    expect(renderSummary(record)).toContain('Waiting on: `.github/workflows/ci.yml`');
    const { record: after } = await resumeScenario('injection', record, false);
    expect(renderSummary(after)).toContain('declined by `bear`');
    const refusedText = renderSummary({
      ...after,
      ledger: null,
      ledgerDigest: null,
      reason: 'x'.repeat(70_000),
    });
    expect(refusedText).toContain('[summary cut]');
    expect(refusedText).toContain('Files changed: none');
  });
});

describe('fix evidence in the receipt and the summary', () => {
  const moved: Evidence = {
    findings: {
      outcome: 'failed',
      reason: '1 moved, 1 the change did not touch',
      secrets: [
        {
          status: 'moved',
          rule: 'stripe`token',
          file: 'src/pay.ts',
          line: 3,
          fingerprint: 'abcdef012345',
          at: 'src/config.ts:9',
        },
        {
          status: 'unchanged',
          rule: 'r',
          file: 'test/fixture.ts',
          line: 1,
          fingerprint: '0123456789ab',
        },
      ],
    },
    regression: {
      outcome: 'no-test',
      tests: [],
      failedBefore: [],
      reason: 'the change edits code and no test file',
    },
  };

  it('the receipt carries the evidence, or null when none was gathered', async () => {
    const { record } = await runScenario('fix');
    expect(buildPredicate(record, verification(), SBOM).verification.evidence).toEqual(
      GOOD_EVIDENCE,
    );
    expect(
      buildPredicate(record, verification(true, clean, null), SBOM).verification.evidence,
    ).toBeNull();
  });

  it('the summary shows both kinds of evidence, quoting names from the repository', async () => {
    const { record } = await runScenario('fix');
    const good = renderSummary(record, verification());
    expect(good).toContain(
      '- Fix evidence, secrets before and after: nothing-to-resolve (`no secret before or after the change`)',
    );
    expect(good).toContain('- Fix evidence, tests on the old code: proven (');
    const bad = renderSummary(record, verification(true, clean, moved));
    expect(bad).toContain(
      '- Fix evidence, secrets before and after: failed (`1 moved, 1 the change did not touch`)',
    );
    expect(bad).toContain(
      "  - moved `stripe'token src/pay.ts:3` fingerprint `abcdef012345`, now at `src/config.ts:9`",
    );
    expect(bad).not.toContain('test/fixture.ts');
    expect(bad).toContain(
      '- Fix evidence, tests on the old code: no-test (`the change edits code and no test file`)',
    );
    expect(bad).toContain('- Failed: `fix evidence: secret abcdef012345');
  });

  it('the summary says when no evidence was gathered, or why a half did not run', async () => {
    const { record } = await runScenario('fix');
    expect(renderSummary(record, verification(true, clean, null))).toContain(
      '- Fix evidence: not gathered',
    );
    const notRun = { outcome: 'not-run', reason: 'gitleaks is not installed' } as const;
    const text = renderSummary(
      record,
      verification(true, clean, { findings: notRun, regression: notRun }),
    );
    expect(text).toContain(
      '- Fix evidence, secrets before and after: not-run (`gitleaks is not installed`)',
    );
  });
});
