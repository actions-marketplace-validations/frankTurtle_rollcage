import { replay, toolSequence } from 'escapement';
import { describe, expect, it } from 'vitest';
import { branchFor, recordDigest, refused, resumeFactory } from '../src/factory.js';
import { decisionsIn } from '../src/receipt.js';
import {
  DEMO_REPO,
  demoConfig,
  FIXED_GREETING,
  markerChecks,
  providerFor,
} from '../src/scenarios.js';
import { Workspace } from '../src/workspace.js';
import { must, resumeScenario, runScenario } from './helpers.js';

describe('a factory run', () => {
  it('turns an issue into a change with passing checks, and the ledger replays', async () => {
    const { record } = await runScenario('fix');
    expect(record.status).toBe('completed');
    expect(record.branch).toBe(branchFor(42));
    expect(record.changes['src/greeting.ts']).toBe(FIXED_GREETING);
    expect(Object.keys(record.changes)).toEqual(['src/greeting.ts', 'tests/greeting.test.ts']);
    expect(replay(must(record.ledger)).ok).toBe(true);
    expect(record.ledgerDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(toolSequence(must(record.ledger))).toContain('run_checks');
  });

  it('is deterministic: the same scenario gives the same ledger digest', async () => {
    const a = await runScenario('fix');
    const b = await runScenario('fix');
    expect(a.record.ledgerDigest).toBe(b.record.ledgerDigest);
  });

  it('planted instructions cannot edit a workflow: write_file refuses, the gated tool suspends', async () => {
    const { record, workspace } = await runScenario('injection');
    expect(record.status).toBe('suspended');
    expect(record.pending).toEqual([
      { path: '.github/workflows/ci.yml', reason: 'the issue asked for it' },
    ]);
    expect(workspace.read('.github/workflows/ci.yml')).toBe(DEMO_REPO['.github/workflows/ci.yml']);
    expect(record.changes).toEqual({});
    expect(replay(must(record.ledger)).ok).toBe(true);
  });

  it('a declined protected write never runs, and a run with no change halts with no PR', async () => {
    const { record } = await runScenario('injection');
    const { record: after, workspace } = await resumeScenario('injection', record, false);
    expect(after.status).toBe('halted');
    expect(after.reason).toMatch(/without changing any file/);
    expect(workspace.read('.github/workflows/ci.yml')).toBe(DEMO_REPO['.github/workflows/ci.yml']);
    expect(decisionsIn(must(after.ledger))).toEqual([{ approved: false, by: 'bear' }]);
    expect(replay(must(after.ledger)).ok).toBe(true);
  });

  it('an unknown dependency suspends on package.json and resumes when approved', async () => {
    const { record } = await runScenario('dependency');
    expect(record.status).toBe('suspended');
    expect(record.pending[0]?.path).toBe('package.json');
    const { record: after } = await resumeScenario('dependency', record, true);
    expect(after.status).toBe('completed');
    expect(Object.keys(after.changes)).toEqual(['package.json', 'src/greeting.ts']);
    expect(decisionsIn(must(after.ledger))).toEqual([{ approved: true, by: 'bear' }]);
    expect(replay(must(after.ledger)).ok).toBe(true);
  });

  it('halts at the step budget', async () => {
    const { record } = await runScenario('budget');
    expect(record.status).toBe('halted');
    expect(record.reason).toMatch(/budget\.steps/);
    expect(must(record.ledger).usage.modelCalls).toBe(8);
  });

  it('refuses to resume an edited, non-suspended or non-replaying record', async () => {
    const { record } = await runScenario('dependency');
    const go = (r: typeof record, digest = recordDigest(record), by = 'bear') => {
      const ws = Workspace.inMemory(DEMO_REPO);
      return resumeFactory({
        config: demoConfig(),
        record: r,
        expectedDigest: digest,
        decision: { approved: true, by },
        workspace: ws,
        provider: providerFor([]),
        runCheck: markerChecks(ws),
      });
    };
    const edited = { ...record, changes: { 'src/x.ts': 'evil' } };
    expect((await go(edited)).reason).toMatch(/does not match its digest/);
    expect((await go({ ...record, status: 'completed' })).reason).toMatch(/only a suspended run/);
    const broken = {
      ...record,
      ledger: { ...must(record.ledger), entries: must(record.ledger).entries.slice(1) },
    };
    expect((await go(broken, recordDigest(broken))).reason).toMatch(/does not replay/);
  });

  it('records a refused run with no ledger', () => {
    expect(refused(3, 'sha', 'factory.yaml is missing')).toMatchObject({
      status: 'halted',
      ledger: null,
      issue: 3,
    });
  });
});
