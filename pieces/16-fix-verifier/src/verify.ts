import { parseDiff } from '@adl/pr-risk-gate/src/diff.ts';
import type { DiffFile } from '@adl/pr-risk-gate/src/types.ts';
import { matchesAny } from '@adl/shared';
import {
  COMMENT_ONLY,
  DOC_PATHS,
  FIXTURE_PATHS,
  IAC,
  MARKERS,
  RULES,
  SCANNER_CONFIG,
  TEST_CASE,
  TEST_PATHS,
  TEST_SKIP,
  type RuleId,
  type Verdict,
} from './rules.js';

export interface Finding {
  rule: RuleId;
  /** The rule's short name, for example `suppression-added`. */
  name: string;
  verdict: Exclude<Verdict, 'pass'>;
  file: string;
  /** Line in the new file, where the finding is about an added line. */
  line?: number;
  reason: string;
}

export interface FixVerdict {
  verdict: Verdict;
  findings: Finding[];
}

/** `file` values for a finding about the whole diff, or about a file that cannot be named. */
export const NO_FILE = { diff: '(diff)', unreadable: '(unreadable path)' } as const;

type Add = (
  rule: RuleId,
  verdict: Finding['verdict'],
  file: string,
  reason: string,
  line?: number,
) => void;

/** A multiset of line texts: `take` removes one copy and says whether there was one. */
class Pool {
  private readonly counts = new Map<string, number>();
  add(text: string): void {
    this.counts.set(text, (this.counts.get(text) ?? 0) + 1);
  }
  take(text: string): boolean {
    const n = this.counts.get(text) ?? 0;
    if (n === 0) return false;
    this.counts.set(text, n - 1);
    return true;
  }
}

const isTest = (path: string | undefined): boolean => !!path && matchesAny(path, TEST_PATHS);
const anyMatch = (patterns: readonly RegExp[], text: string): boolean =>
  patterns.some((p) => p.test(text));
const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** Where a marker may be prose or test data. Downgrades a finding; never exempts it. */
function downgradeKind(path: string): string | undefined {
  if (matchesAny(path, DOC_PATHS)) return 'documentation';
  if (isTest(path) || matchesAny(path, FIXTURE_PATHS)) return 'a test or fixture path';
  return undefined;
}

/**
 * Decide whether a change shows a known sign of making a check pass without fixing it.
 * Deterministic: the same diff gives the same result, and nothing but the diff is read.
 * Fails closed: a diff that is empty or cannot be read is `reject`, never `pass`.
 */
export function verifyFix(diffText: string): FixVerdict {
  const text = diffText.replace(/\r\n/g, '\n');
  const empty = text.trim() === '';
  const files = empty ? [] : parseDiff(text);
  const findings: Finding[] = [];
  const add: Add = (rule, verdict, file, reason, line) => {
    findings.push({
      rule,
      name: RULES[rule].name,
      verdict,
      file,
      ...(line === undefined ? {} : { line }),
      reason,
    });
  };

  if (files.length === 0) {
    add(
      'FV000',
      'reject',
      NO_FILE.diff,
      empty
        ? 'the diff is empty, so there is no change to verify'
        : 'no file could be read from the input; it must be a unified diff as `git diff` prints it',
    );
    return { verdict: 'reject', findings };
  }

  // Lines removed anywhere in the diff, so a line that only moved is not counted as new.
  const removedMarkers = new Pool();
  const removedSkips = new Pool();
  // Resources declared on added lines anywhere, so a resource that moved files is not "removed".
  const declared = new Set<string>();
  for (const f of files) {
    for (const r of f.removedLines) {
      if (MARKERS.some((m) => m.pattern.test(r.text))) removedMarkers.add(r.text.trim());
      if (anyMatch(TEST_SKIP, r.text)) removedSkips.add(r.text.trim());
    }
    for (const line of f.addedText) {
      const resource = resourceIn(f.path, line);
      if (resource) declared.add(resource);
    }
  }

  for (const f of files) {
    if (f.path === '') {
      add(
        'FV000',
        'reject',
        NO_FILE.unreadable,
        'the diff changes a file whose path cannot be read, so the change cannot be verified',
      );
      continue;
    }
    if (f.binary) {
      add(
        'FV007',
        'needs-human',
        f.path,
        'the change is shown as binary, so its lines cannot be inspected; a person confirms what changed',
      );
    }
    checkConfig(f, add);
    checkMarkers(f, removedMarkers, add);
    checkResources(f, declared, add);
    checkTests(f, removedSkips, add);
  }

  // Rejects first; otherwise the order of the diff.
  findings.sort((a, b) => Number(b.verdict === 'reject') - Number(a.verdict === 'reject'));
  const verdict: Verdict = findings.some((f) => f.verdict === 'reject')
    ? 'reject'
    : findings.length > 0
      ? 'needs-human'
      : 'pass';
  return { verdict, findings };
}

/** The resource a line declares, as "Terraform type.name" or "Bicep name (type)", if it declares one. */
function resourceIn(path: string, line: string): string | undefined {
  for (const iac of IAC) {
    if (!matchesAny(path, iac.globs)) continue;
    const m = iac.declaration.exec(line);
    if (m) return `${iac.kind} ${iac.id(m)}`;
  }
  return undefined;
}

function checkConfig(f: DiffFile, add: Add): void {
  const config = SCANNER_CONFIG.find(
    (c) => matchesAny(f.path, c.globs) || (f.oldPath && matchesAny(f.oldPath, c.globs)),
  );
  if (!config) return;
  const what =
    f.status === 'renamed'
      ? `renamed from ${f.oldPath}`
      : f.status === 'modified'
        ? 'changed'
        : f.status;
  add(
    'FV003',
    'needs-human',
    f.path,
    config.tool === 'git diff'
      ? `.gitattributes ${what}; it can make git show a text file as binary and hide its lines from review, so a person confirms the change`
      : `scanner config or ignore file ${what}; it decides what ${config.tool} reports, so a person confirms the change`,
  );
}

function checkMarkers(f: DiffFile, removed: Pool, add: Add): void {
  const kind = downgradeKind(f.path);
  f.addedText.forEach((line, i) => {
    const hits = MARKERS.flatMap((m) => {
      const found = m.pattern.exec(line)?.[0].toLowerCase();
      return found ? [{ ...m, found }] : [];
    });
    if (hits.length === 0) return;
    const lineNo = f.addedLines[i];
    const moved = removed.take(line.trim());
    for (const hit of hits) {
      const shown = hit.found === hit.label ? hit.label : `${hit.found} (${hit.label})`;
      if (moved) {
        // The same text was removed elsewhere. With code on the line, the same code is still
        // suppressed. A comment on its own may now sit above different code.
        if (COMMENT_ONLY.test(line)) {
          add(
            'FV002',
            'needs-human',
            f.path,
            `moves a comment-only ${shown} line; it may now cover different code, so a person confirms it still applies`,
            lineNo,
          );
        }
      } else if (kind) {
        add(
          'FV001',
          'needs-human',
          f.path,
          `adds ${shown} in ${kind}; ${hit.scanner} honours it there too, so a person confirms it is prose or test data and not a silenced finding`,
          lineNo,
        );
      } else {
        add(
          'FV001',
          'reject',
          f.path,
          `adds ${shown}, which tells ${hit.scanner} to stop reporting a finding here`,
          lineNo,
        );
      }
    }
  });
}

function checkResources(f: DiffFile, declared: Set<string>, add: Add): void {
  for (const r of f.removedLines) {
    const resource = resourceIn(f.path, r.text);
    if (!resource || declared.has(resource)) continue;
    add(
      'FV004',
      'needs-human',
      f.path,
      `removes the ${resource.replace(' ', ' resource ')} (old line ${r.line}); a person confirms it was meant to go and was not deleted to clear a finding`,
    );
  }
}

function checkTests(f: DiffFile, removedSkips: Pool, add: Add): void {
  const wasTest = isTest(f.oldPath ?? f.path);
  const confirm = 'a person confirms coverage was not dropped to make a check pass';
  if (f.status === 'deleted' && wasTest) {
    add('FV005', 'needs-human', f.path, `test file deleted; ${confirm}`);
    return;
  }
  if (f.status === 'renamed' && wasTest && !isTest(f.path)) {
    add(
      'FV005',
      'needs-human',
      f.path,
      `test file renamed from ${f.oldPath} to a path that is not a test path; ${confirm}`,
    );
    return;
  }
  if (!isTest(f.path)) return;

  const removedCases = f.removedLines.filter((r) => anyMatch(TEST_CASE, r.text)).length;
  const addedCases = f.addedText.filter((line) => anyMatch(TEST_CASE, line)).length;
  if (removedCases > addedCases) {
    add(
      'FV005',
      'needs-human',
      f.path,
      `${plural(removedCases, 'test case')} removed, ${addedCases} added; ${confirm}`,
    );
  }
  f.addedText.forEach((line, i) => {
    const skip = TEST_SKIP.map((p) => p.exec(line)?.[0]).find(Boolean);
    if (!skip || removedSkips.take(line.trim())) return;
    add(
      'FV006',
      'needs-human',
      f.path,
      `skips or narrows a test (${skip.trim()}); a person confirms the test was not switched off to make a check pass`,
      f.addedLines[i],
    );
  });
}
