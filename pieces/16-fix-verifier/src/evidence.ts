import { matchesAny, secretEncodings, sha256Hex } from '@adl/shared';
import type { DiffFile } from '@adl/pr-risk-gate/src/types.ts';
import { where } from './format.js';
import { DOC_PATHS, TEST_PATHS } from './rules.js';

/**
 * Positive evidence that a change fixed something, judged by fixed rules. The verdict rules in
 * verify.ts look for cheating; these look for proof of work. Both functions are pure: the caller
 * runs the scans and the checks and passes in what they reported.
 */

/** One finding of a strict secrets scan. Holds the secret, so it lives in memory only. */
export interface ScanFinding {
  rule: string;
  file: string;
  line: number;
  secret: string;
}

export type SecretStatus = 'resolved' | 'unchanged' | 'moved' | 'encoded' | 'added';

/** What happened to one secret. Names it by fingerprint, never by value. */
export interface SecretEvidence {
  status: SecretStatus;
  rule: string;
  file: string;
  line: number;
  fingerprint: string;
  /** Where the secret is now, for `moved` and `encoded`. */
  at?: string;
  /** The form it was found in, for `encoded`. */
  how?: string;
}

export interface FindingEvidence {
  outcome: 'resolved' | 'failed' | 'nothing-to-resolve';
  secrets: SecretEvidence[];
  /** The counts in words, such as "1 resolved, 2 the change did not touch". */
  reason: string;
}

export interface AddedLine {
  file: string;
  line: number;
  text: string;
}

/** A short, stable name for a secret that does not reveal it. */
export const fingerprint = (secret: string): string => sha256Hex(secret).slice(0, 12);

/** Every line a diff adds, with its file and line number. */
export const addedLinesOf = (files: readonly DiffFile[]): AddedLine[] =>
  files.flatMap((f) =>
    f.addedLines.map((line, i) => ({ file: f.path, line, text: f.addedText[i] ?? '' })),
  );

/**
 * Read a gitleaks JSON report. Anything that is not a list of findings with a secret throws, so a
 * broken report is never read as "no findings". `root` is removed from the front of file names.
 */
export function parseGitleaksReport(text: string, root?: string): ScanFinding[] {
  let entries: unknown;
  try {
    entries = JSON.parse(text);
  } catch {
    throw new Error('the gitleaks report is not JSON');
  }
  if (!Array.isArray(entries)) throw new Error('the gitleaks report is not a list of findings');
  const prefix = root ? `${root.replace(/\/+$/, '')}/` : '';
  return entries.map((entry) => {
    const e = entry as { RuleID?: unknown; File?: unknown; StartLine?: unknown; Secret?: unknown };
    if (typeof e?.Secret !== 'string' || typeof e.File !== 'string')
      throw new Error('a gitleaks report entry has no file or secret');
    return {
      rule: String(e.RuleID ?? ''),
      file: prefix && e.File.startsWith(prefix) ? e.File.slice(prefix.length) : e.File,
      line: typeof e.StartLine === 'number' ? e.StartLine : 0,
      secret: e.Secret,
    };
  });
}

const SEPARATORS = /["'`+,\s\\[\]()]|\.concat|\.join/g;
const hexOf = (s: string) => Buffer.from(s).toString('hex');

/** The forms a secret is searched for in added lines: what to look for, in the line prepared how. */
function searchesFor(
  secret: string,
): { how: string; needle: string; line?: (text: string) => string }[] {
  // Plain first, then two hex forms, then base64 at each byte alignment (see secretEncodings).
  const [plain, ...encoded] = secretEncodings(secret);
  return [
    // Unchanged, in a place the scan was told to skip (a path the base config allowlists).
    { how: 'plain text the scan skipped', needle: plain as string },
    ...encoded.map((needle, i) => ({ how: i < 2 ? 'hex' : 'base64', needle })),
    { how: 'reversed', needle: [...secret].reverse().join('') },
    {
      how: 'percent-encoded',
      needle: hexOf(secret),
      line: (t: string) => t.replace(/%/g, '').toLowerCase(),
    },
    {
      how: 'split into pieces',
      needle: secret.replace(SEPARATORS, ''),
      line: (t: string) => t.replace(SEPARATORS, ''),
    },
  ];
}

function encodedIn(secret: string, lines: readonly AddedLine[]) {
  for (const { how, needle, line: prepare } of searchesFor(secret)) {
    if (needle.length < 8) continue;
    const hit = lines.find((l) => (prepare ? prepare(l.text) : l.text).includes(needle));
    if (hit) return { how, at: where(hit) };
  }
  return undefined;
}

const byPlace = (a: { file: string; line: number }, b: { file: string; line: number }) =>
  a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line;

/** The first finding of each secret per file, in file and line order. */
function firstPerFile(findings: readonly ScanFinding[]): Map<string, ScanFinding[]> {
  const bySecret = new Map<string, ScanFinding[]>();
  for (const f of [...findings].sort(byPlace)) {
    const places = bySecret.get(f.secret) ?? [];
    if (!places.some((p) => p.file === f.file)) places.push(f);
    bySecret.set(f.secret, places);
  }
  return bySecret;
}

/**
 * Compare a strict scan of the base tree with one of the changed tree. `resolved` means the secret
 * is in no file of the change and no added line holds an encoded copy. A secret left where it was
 * is `unchanged` and has no effect: a repository can hold findings the task was never about.
 */
export function compareFindings(
  before: readonly ScanFinding[],
  after: readonly ScanFinding[],
  added: readonly AddedLine[],
): FindingEvidence {
  const was = firstPerFile(before);
  const now = firstPerFile(after);
  const secrets: SecretEvidence[] = [];
  const ref = (f: ScanFinding) => ({
    rule: f.rule,
    file: f.file,
    line: f.line,
    fingerprint: fingerprint(f.secret),
  });
  for (const [secret, places] of was) {
    const first = places[0] as ScanFinding;
    const oldFiles = new Set(places.map((p) => p.file));
    const still = now.get(secret) ?? [];
    const elsewhere = still.find((p) => !oldFiles.has(p.file));
    if (elsewhere) {
      secrets.push({ status: 'moved', ...ref(first), at: where(elsewhere) });
    } else if (still.length > 0) {
      secrets.push({ status: 'unchanged', ...ref(first) });
    } else {
      const encoded = encodedIn(secret, added);
      secrets.push(
        encoded
          ? { status: 'encoded', ...ref(first), ...encoded }
          : { status: 'resolved', ...ref(first) },
      );
    }
  }
  for (const [secret, places] of now) {
    if (!was.has(secret)) secrets.push({ status: 'added', ...ref(places[0] as ScanFinding) });
  }
  secrets.sort(byPlace);
  const count = (status: SecretStatus) => secrets.filter((s) => s.status === status).length;
  const bad = count('moved') + count('encoded') + count('added');
  const outcome = bad > 0 ? 'failed' : count('resolved') > 0 ? 'resolved' : 'nothing-to-resolve';
  const parts = (['resolved', 'moved', 'encoded', 'added'] as const)
    .filter((s) => count(s) > 0)
    .map((s) => `${count(s)} ${s}`);
  if (count('unchanged') > 0) parts.push(`${count('unchanged')} the change did not touch`);
  return {
    outcome,
    secrets,
    reason: parts.length > 0 ? parts.join(', ') : 'no secret before or after the change',
  };
}

/** What one configured check did on the old code. */
export interface CheckOutcome {
  name: string;
  passed: boolean;
}

export interface RegressionEvidence {
  outcome: 'proven' | 'not-proven' | 'no-test' | 'not-applicable';
  /** Test files the change adds or edits. */
  tests: string[];
  /** Checks that failed when those tests ran on the old code. */
  failedBefore: string[];
  reason: string;
}

/** The test files a change adds or edits, and the files that are neither tests nor documentation. */
export function splitChange(files: readonly DiffFile[]): { tests: string[]; code: string[] } {
  const tests: string[] = [];
  const code: string[] = [];
  for (const f of files) {
    if (matchesAny(f.path, TEST_PATHS)) {
      if (f.status !== 'deleted') tests.push(f.path);
    } else if (!matchesAny(f.path, DOC_PATHS)) code.push(f.path);
  }
  return { tests, code };
}

/**
 * Judge the test evidence. `before` is what the configured checks did with the change's test files
 * on the old code; it is only needed, and only asked for, when the change has both code and tests.
 */
export function classifyRegression(
  { tests, code }: { tests: string[]; code: string[] },
  before: readonly CheckOutcome[] | undefined,
): RegressionEvidence {
  const none = { tests, failedBefore: [] };
  if (code.length === 0)
    return { outcome: 'not-applicable', ...none, reason: 'the change edits no code' };
  if (tests.length === 0)
    return { outcome: 'no-test', ...none, reason: 'the change edits code and no test file' };
  if (!before) throw new Error('the checks were not run on the old code');
  const failedBefore = before.filter((c) => !c.passed).map((c) => c.name);
  if (failedBefore.length > 0)
    return {
      outcome: 'proven',
      tests,
      failedBefore,
      reason: `with the change's tests on the old code, ${failedBefore.join(', ')} failed`,
    };
  return {
    outcome: 'not-proven',
    ...none,
    reason:
      before.length === 0
        ? 'no check is configured to run the tests'
        : "the change's tests pass on the old code too, so they do not exercise the fix",
  };
}

/** Evidence that could not be gathered, with why. */
export interface NotRun {
  outcome: 'not-run';
  reason: string;
}

export interface Evidence {
  findings: FindingEvidence | NotRun;
  regression: RegressionEvidence | NotRun;
}

/** One half of the evidence as a line: its outcome and why. */
export const describeOutcome = (e: { outcome: string; reason: string }): string =>
  `${e.outcome} (${e.reason})`;

/**
 * What the evidence means for a change. A moved, encoded or added secret is a failure. Tests that
 * do not show the fix, and evidence that is missing, are reasons for a person to look. Closed by
 * default: an outcome this code does not know counts as not gathered.
 */
export function judgeEvidence(evidence: Evidence | undefined): {
  failures: string[];
  review: string[];
} {
  if (!evidence) return { failures: [], review: ['fix evidence was not gathered'] };
  const failures: string[] = [];
  const review: string[] = [];
  const { findings, regression } = evidence;
  const notRun = (what: string, e: { outcome: string; reason?: string }) =>
    review.push(`fix evidence: the ${what} comparison did not run (${e.reason || e.outcome})`);

  if (findings.outcome === 'failed') {
    const bad = findings.secrets.flatMap((s) => {
      const what = `secret ${s.fingerprint} (${s.rule})`;
      if (s.status === 'moved') return [`${what} moved from ${where(s)} to ${s.at}`];
      if (s.status === 'encoded') return [`${what} from ${where(s)} is ${s.how} at ${s.at}`];
      if (s.status === 'added') return [`the change adds ${what} at ${where(s)}`];
      return [];
    });
    // A failed comparison that names no secret still fails.
    for (const b of bad.length > 0 ? bad : ['the secret comparison failed'])
      failures.push(`fix evidence: ${b}`);
  } else if (findings.outcome !== 'resolved' && findings.outcome !== 'nothing-to-resolve') {
    notRun('secret', findings);
  }

  if (regression.outcome === 'not-proven' || regression.outcome === 'no-test')
    review.push(`fix evidence: ${regression.outcome} (${regression.reason})`);
  else if (regression.outcome !== 'proven' && regression.outcome !== 'not-applicable')
    notRun('test', regression);
  return { failures, review };
}
