import { sha256Hex } from '@adl/shared';
import type { RunLedger } from 'escapement';
import { ledgerDigest, replaysOk, type Decision, type FactoryRecord } from './factory.js';
import type { Verification } from './verify.js';

export const PREDICATE_TYPE = 'https://github.com/frankTurtle/rollcage/software-factory/receipt/v1';
export const STATEMENT_TYPE = 'https://in-toto.io/Statement/v1';

/** The decisions people made on this run, read from the ledger. */
export function decisionsIn(ledger: RunLedger): Decision[] {
  return ledger.entries.flatMap((e) => {
    const ev = e.event as { type: string; approved?: boolean; by?: string };
    return ev.type === 'run.resumed' ? [{ approved: ev.approved === true, by: String(ev.by) }] : [];
  });
}

export interface ReceiptPredicate {
  issue: number;
  branch: string;
  baseSha: string;
  ledger: {
    digest: string;
    runId: string;
    status: string;
    modelCalls: number;
    toolCalls: number;
    totalTokens: number;
    decisions: Decision[];
  };
  verification: {
    passed: boolean;
    failures: string[];
    risk: Verification['risk'];
    route: Verification['route'];
    results: Verification['results'];
    /** Piece 16's verdict on how the checks came to pass, and what it found. */
    fixVerifier: Verification['fix'];
    /** Fix evidence: secrets before and after, and tests on the old code. Null when not gathered. */
    evidence: NonNullable<Verification['evidence']> | null;
  };
  /** sha256 of the CycloneDX SBOM piece 05 produced for the change, when there is one. */
  sbomDigest: string | null;
}

/**
 * The receipt: an in-toto predicate binding the patch to the run ledger, the independent
 * verification and the SBOM. The workflow signs it keyless with GitHub artifact attestations
 * (Sigstore), the same mechanism as piece 10; the patch is the attestation subject.
 */
export function buildPredicate(
  record: FactoryRecord,
  verification: Verification,
  sbomText: string | null,
): ReceiptPredicate {
  if (record.status !== 'completed' || !record.ledger) {
    throw new Error(`a receipt is only issued for a completed run, not a ${record.status} one`);
  }
  const { ledger } = record;
  return {
    issue: record.issue,
    branch: record.branch,
    baseSha: record.baseSha,
    ledger: {
      digest: ledgerDigest(ledger),
      runId: ledger.runId,
      status: ledger.outcome?.status ?? 'unfinished',
      modelCalls: ledger.usage.modelCalls,
      toolCalls: ledger.usage.toolCalls,
      totalTokens: ledger.usage.totalTokens,
      decisions: decisionsIn(ledger),
    },
    verification: {
      passed: verification.passed,
      failures: verification.failures,
      risk: verification.risk,
      route: verification.route,
      results: verification.results,
      fixVerifier: verification.fix,
      evidence: verification.evidence ?? null,
    },
    sbomDigest: sbomText === null ? null : sha256Hex(sbomText),
  };
}

/** The full in-toto Statement, as the attestation carries it. */
export function buildStatement(patch: string, predicate: ReceiptPredicate) {
  return {
    _type: STATEMENT_TYPE,
    subject: [
      { name: `${predicate.branch.replace('/', '-')}.patch`, digest: { sha256: sha256Hex(patch) } },
    ],
    predicateType: PREDICATE_TYPE,
    predicate,
  };
}

export interface ReceiptCheck {
  ok: boolean;
  problems: string[];
}

/**
 * Check a receipt against the artifacts it names: the patch digest, the ledger digest, the ledger
 * replaying exactly, the verification having passed, and the SBOM digest. The signature itself is
 * checked by `gh attestation verify` (piece 10's gate); this checks what was signed.
 */
export function checkReceipt(
  statement: ReturnType<typeof buildStatement>,
  artifacts: { patch: string; ledger: RunLedger; sbomText: string | null },
): ReceiptCheck {
  const problems: string[] = [];
  const p = statement.predicate;
  if (statement._type !== STATEMENT_TYPE) problems.push('not an in-toto v1 statement');
  if (statement.predicateType !== PREDICATE_TYPE) problems.push('not a software-factory receipt');
  if (statement.subject[0]?.digest.sha256 !== sha256Hex(artifacts.patch))
    problems.push('the patch does not match the receipt subject');
  if (p.ledger.digest !== ledgerDigest(artifacts.ledger))
    problems.push('the ledger does not match the digest in the receipt');
  if (!replaysOk(artifacts.ledger)) problems.push('the ledger does not replay');
  if (!p.verification.passed) problems.push('the receipt records a failed verification');
  const sbom = artifacts.sbomText === null ? null : sha256Hex(artifacts.sbomText);
  if (p.sbomDigest !== sbom) problems.push('the SBOM does not match the digest in the receipt');
  return { ok: problems.length === 0, problems };
}
