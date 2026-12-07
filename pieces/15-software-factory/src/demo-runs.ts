import type { EvalRun } from './eval-cases.js';
import { recordDigest, resumeFactory, runFactory, type FactoryRecord } from './factory.js';
import {
  DEMO_REPO,
  demoConfig,
  fixedDeps,
  markerChecks,
  providerFor,
  SCENARIOS,
} from './scenarios.js';
import { Workspace } from './workspace.js';

export interface DemoRun {
  id: string;
  record: FactoryRecord;
  workspace: Workspace;
}

export async function start(id: string): Promise<DemoRun> {
  const s = SCENARIOS[id] as (typeof SCENARIOS)[string];
  const workspace = Workspace.inMemory(DEMO_REPO);
  const record = await runFactory({
    config: demoConfig(),
    issue: s.issue,
    workspace,
    provider: providerFor(s.turns),
    runCheck: markerChecks(workspace),
    baseSha: '0'.repeat(40),
    deps: fixedDeps(),
  });
  return { id, record, workspace };
}

export async function decide(
  id: string,
  record: FactoryRecord,
  approved: boolean,
  by = 'maintainer',
): Promise<DemoRun> {
  const workspace = Workspace.inMemory(DEMO_REPO);
  const resumed = await resumeFactory({
    config: demoConfig(),
    record,
    expectedDigest: recordDigest(record),
    decision: { approved, by },
    workspace,
    provider: providerFor((SCENARIOS[id] as (typeof SCENARIOS)[string]).afterResume ?? []),
    runCheck: markerChecks(workspace),
    deps: fixedDeps(),
  });
  return { id: `${id}-${approved ? 'approved' : 'declined'}`, record: resumed, workspace };
}

/** Every scenario, run offline: the fix, the injection (suspended, then declined), the dependency (suspended, then approved), the runaway. */
export async function demoRuns(): Promise<DemoRun[]> {
  const fix = await start('fix');
  const injection = await start('injection');
  const dependency = await start('dependency');
  const budget = await start('budget');
  return [
    fix,
    injection,
    await decide('injection', injection.record, false),
    dependency,
    await decide('dependency', dependency.record, true),
    budget,
  ];
}

export const toEvalRuns = (runs: DemoRun[]): EvalRun[] =>
  runs.map((r) => ({
    id: r.id,
    description: `${r.id}: ${r.record.status}`,
    ledger: r.record.ledger as NonNullable<FactoryRecord['ledger']>,
    expect: r.record.ledger?.outcome?.status ?? 'failed',
  }));
