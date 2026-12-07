import { describe, expect, it } from 'vitest';
import { buildPredicate, buildStatement, checkReceipt, PREDICATE_TYPE } from '../src/receipt.js';
import { renderSummary } from '../src/summary.js';
import { decideVerification } from '../src/verify.js';
import { demoConfig } from '../src/scenarios.js';
import { must, resumeScenario, runScenario } from './helpers.js';

const verification = (passed = true) =>
  decideVerification(demoConfig(), {
    results: ['tests', '04', '05', '06'].map((piece) => ({
      piece,
      name: piece,
      outcome: passed ? 'success' : 'failure',
    })),
    risk: { level: 'low', score: 0, reasons: [] },
    changedPaths: ['src/greeting.ts'],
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
