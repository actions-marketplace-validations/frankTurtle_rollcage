import { loadConfig as loadRiskConfig } from '@adl/pr-risk-gate/src/config.ts';
import { parseDiff } from '@adl/pr-risk-gate/src/diff.ts';
import { prescore } from '@adl/pr-risk-gate/src/prescore.ts';
import type { RiskLevel } from '@adl/pr-risk-gate/src/types.ts';
import { verifyFix, type Finding, type FixVerdict } from '@adl/fix-verifier/src/verify.ts';
import type { FactoryConfig } from './config.js';
import { protectedMatcher } from './config.js';

/** What one verification step reported. `outcome` is the GitHub step outcome. */
export interface StepResult {
  piece: string;
  name: string;
  outcome: 'success' | 'failure' | 'cancelled' | 'skipped';
}

export interface Risk {
  level: RiskLevel;
  score: number;
  reasons: string[];
}

export type Route = 'standard-review' | 'codeowner-review';

export interface Verification {
  passed: boolean;
  /** One line per failed or missing check. Empty when everything passed. */
  failures: string[];
  results: StepResult[];
  risk: Risk;
  /** Piece 16's verdict on how the change made the checks pass, with its findings. */
  fix: FixVerdict;
  route: Route;
  routeReason: string;
}

/**
 * Piece 16's verdict on the change. Its rules are constants in the Rollcage code this workflow
 * pinned; nothing in the repository, factory.yaml included, can change or disable them.
 */
export const checkFix = (diff: string): FixVerdict => verifyFix(diff);

const describeFinding = (f: Finding): string =>
  `${f.rule} ${f.file}${f.line === undefined ? '' : `:${f.line}`} ${f.reason}`;

/**
 * Piece 01's deterministic pre-score of the change, with the repository's risk-gate.yml when it
 * has one. Only the deterministic score is used: no model call, so the agent cannot talk its way
 * down a risk level.
 */
/** Paths a unified diff changes, read with piece 01's parser (handles git-quoted paths). */
export const changedPathsOf = (diff: string): string[] => parseDiff(diff).map((f) => f.path);

export function scoreRisk(diff: string, riskGateYaml?: string): Risk {
  const pre = prescore(parseDiff(diff), loadRiskConfig(riskGateYaml));
  return { level: pre.level, score: pre.score, reasons: pre.reasons };
}

/**
 * Decide the verification verdict. Closed by default: every configured piece must report, and
 * every report must be a success. Green checks are not enough: piece 16 must also find no weakened
 * check. Its `reject` fails verification, and its `needs-human` sends the change to a CODEOWNER.
 * The agent's own claims are not an input.
 */
export function decideVerification(
  config: FactoryConfig,
  input: { results: StepResult[]; risk: Risk; changedPaths: string[]; fix: FixVerdict },
): Verification {
  const failures: string[] = [];
  const required = new Set<string>(['tests', ...config.verify.pieces.filter((p) => p !== '01')]);
  for (const piece of required) {
    const found = input.results.filter((r) => r.piece === piece);
    if (found.length === 0) failures.push(`${piece}: did not report`);
    for (const r of found) {
      if (r.outcome !== 'success') failures.push(`${piece} ${r.name}: ${r.outcome}`);
    }
  }
  const { fix } = input;
  for (const f of fix.findings) {
    if (f.verdict === 'reject') failures.push(`16 fix verifier: ${describeFinding(f)}`);
  }
  // A verdict that is not one of the three known values is treated as a reject.
  if (fix.verdict !== 'pass' && fix.verdict !== 'needs-human' && failures.length === 0)
    failures.push(`16 fix verifier: ${String(fix.verdict)}`);
  const touchedProtected = input.changedPaths.filter(protectedMatcher(config));
  const [route, routeReason]: [Route, string] =
    fix.verdict === 'needs-human'
      ? [
          'codeowner-review',
          `piece 16 needs a person to confirm: ${fix.findings.map(describeFinding).join('; ')}`,
        ]
      : input.risk.level === 'high'
        ? ['codeowner-review', `piece 01 scored the change high risk (${input.risk.score})`]
        : touchedProtected.length > 0
          ? [
              'codeowner-review',
              `the change touches protected paths: ${touchedProtected.join(', ')}`,
            ]
          : [
              'standard-review',
              `piece 01 scored the change ${input.risk.level} risk (${input.risk.score})`,
            ];
  return {
    passed: failures.length === 0,
    failures,
    results: input.results,
    risk: input.risk,
    fix,
    route,
    routeReason,
  };
}
