import { canonicalJson, sha256Hex } from '@adl/shared';
import {
  createAssembler,
  replay,
  resume,
  run,
  serializeLedger,
  type ContextAssembler,
  type ModelProvider,
  type RunDeps,
  type RunLedger,
  type RunResult,
} from 'escapement';
import type { FactoryConfig } from './config.js';
import { toBudget } from './config.js';
import { wrapIssue } from './intake.js';
import { buildTools, GATED_TOOL, type CheckRunner } from './tools.js';
import type { Workspace } from './workspace.js';

/** A person's decision on a suspended run. */
export interface Decision {
  approved: boolean;
  by: string;
}

export interface Issue {
  number: number;
  title: string;
  body: string;
}

export type FactoryStatus = 'completed' | 'suspended' | 'halted';

/**
 * Everything a run leaves behind. A completed run carries the change for the draft PR; a suspended
 * one carries what the resume needs; a halted one carries the reason. Every status has a ledger,
 * except a run refused before it started, which has `ledger: null` and says why.
 */
export interface FactoryRecord {
  version: 1;
  issue: number;
  branch: string;
  status: FactoryStatus;
  reason: string;
  /** Commit the run started from. A resume must start from the same commit. */
  baseSha: string;
  /** Path to full new content for every file the run changed. */
  changes: Record<string, string>;
  /** The protected-path calls waiting for a decision, when suspended. */
  pending: { path: string; reason: string }[];
  ledger: RunLedger | null;
  /** sha256 of the canonical ledger JSON. What the receipt signs. */
  ledgerDigest: string | null;
}

export interface FactoryOptions {
  config: FactoryConfig;
  issue: Issue;
  workspace: Workspace;
  provider: ModelProvider;
  runCheck: CheckRunner;
  baseSha: string;
  /** Fixed clock, rng and ids for tests and replay. */
  deps?: Partial<RunDeps>;
}

export const branchFor = (issue: number): string => `factory/${issue}`;

/** True when the ledger replays exactly. A malformed ledger counts as not replaying instead of throwing. */
export function replaysOk(ledger: RunLedger): boolean {
  try {
    return replay(ledger).ok;
  } catch {
    return false;
  }
}

export const ledgerDigest = (ledger: RunLedger): string => sha256Hex(serializeLedger(ledger));

/** sha256 over the record's identity, so a resume can refuse a record edited after it was stored. */
export const recordDigest = (record: FactoryRecord): string =>
  sha256Hex(
    canonicalJson({
      issue: record.issue,
      baseSha: record.baseSha,
      changes: record.changes,
      ledgerDigest: record.ledgerDigest,
    }),
  );

export const SYSTEM_PROMPT = [
  'You are a software engineer working inside a sandboxed repository checkout.',
  'Make the smallest change that resolves the issue, add or update tests, and run the checks.',
  'Use list_files, search_files and read_file to understand the code first.',
  'Use write_file for ordinary files. Protected paths (workflows, policy, config) are refused there;',
  'only use write_protected_file when the change cannot be made any other way, and give a reason.',
  'You have no shell, no network, and no git. When done, reply with a short summary of the change.',
].join(' ');

export const makeAssembler = (): ContextAssembler =>
  createAssembler({
    budget: { total: 64_000, reserveForOutput: 8_000 },
    systemPrompt: SYSTEM_PROMPT,
  });

const runConfig = (config: FactoryConfig) => ({ budget: toBudget(config) });

/** A record for a run that never started: no ledger, and the reason. */
export function refused(issue: number, baseSha: string, reason: string): FactoryRecord {
  return {
    version: 1,
    issue,
    branch: branchFor(issue),
    status: 'halted',
    reason,
    baseSha,
    changes: {},
    pending: [],
    ledger: null,
    ledgerDigest: null,
  };
}

function toRecord(
  issue: number,
  baseSha: string,
  workspace: Workspace,
  result: RunResult,
): FactoryRecord {
  const { outcome, ledger } = result;
  const changes = workspace.changes();
  const base = {
    ...refused(issue, baseSha, ''),
    changes,
    ledger,
    ledgerDigest: ledgerDigest(ledger),
  };
  switch (outcome.status) {
    case 'completed':
      return Object.keys(changes).length === 0
        ? {
            ...base,
            reason: 'the run finished without changing any file, so there is nothing to propose',
          }
        : { ...base, status: 'completed', reason: outcome.output.slice(0, 2_000) };
    case 'suspended':
      return {
        ...base,
        status: 'suspended',
        reason: 'waiting for a maintainer to approve or decline a change to a protected path',
        pending: outcome.awaiting.calls
          .filter((c) => c.name === GATED_TOOL)
          .map((c) => ({ path: String(c.args['path']), reason: String(c.args['reason'] ?? '') })),
      };
    default:
      return {
        ...base,
        reason: `run ${outcome.status}, ${outcome.error.code}: ${outcome.error.message}`,
      };
  }
}

/** Run the agent on one issue. Never throws for an agent failure: the record says what happened. */
export async function runFactory(options: FactoryOptions): Promise<FactoryRecord> {
  const { config, issue, workspace } = options;
  const result = await run({
    goal: wrapIssue(issue),
    runId: `factory-${issue.number}`,
    seed: `factory-${issue.number}`,
    provider: options.provider,
    tools: buildTools({ config, workspace, runCheck: options.runCheck }),
    assembler: makeAssembler(),
    config: runConfig(config),
    ...(options.deps ? { deps: options.deps } : {}),
  });
  return toRecord(issue.number, options.baseSha, workspace, result);
}

export interface ResumeInput extends Omit<FactoryOptions, 'issue' | 'baseSha'> {
  record: FactoryRecord;
  /** Digest stored when the run suspended. The resume refuses a record that no longer matches it. */
  expectedDigest: string;
  decision: Decision;
}

/**
 * Continue a suspended run after a maintainer decided. The workspace must be a fresh checkout of
 * `record.baseSha`; the recorded changes are written back first, so the run continues on the same
 * files it stopped on. Approval names the person; Escapement records it in the ledger.
 */
export async function resumeFactory(input: ResumeInput): Promise<FactoryRecord> {
  const { record, workspace, config, decision } = input;
  const halt = (reason: string) => ({ ...record, status: 'halted' as const, reason, pending: [] });
  if (record.status !== 'suspended' || !record.ledger)
    return halt('only a suspended run can resume');
  if (recordDigest(record) !== input.expectedDigest) {
    return halt('the stored run record does not match its digest, so it was not resumed');
  }
  if (!replaysOk(record.ledger))
    return halt('the stored ledger does not replay, so it was not resumed');
  workspace.apply(record.changes);
  const result = await resume(record.ledger, {
    provider: input.provider,
    tools: buildTools({ config, workspace, runCheck: input.runCheck }),
    assembler: makeAssembler(),
    decision,
    ...(input.deps ? { deps: input.deps } : {}),
  });
  return toRecord(record.issue, record.baseSha, workspace, result);
}
