import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDiff } from '@adl/pr-risk-gate/src/diff.ts';
import {
  addedLinesOf,
  classifyRegression,
  compareFindings,
  parseGitleaksReport,
  splitChange,
  type CheckOutcome,
  type Evidence,
  type NotRun,
  type ScanFinding,
} from '@adl/fix-verifier/src/evidence.ts';
import type { FactoryConfig } from './config.js';
import type { CheckRunner } from './tools.js';

/** A strict secrets scan of the tree at one commit. Throws when it cannot scan. */
export type TreeScan = (sha: string) => ScanFinding[];

export interface EvidenceInput {
  /** A checkout whose HEAD is the change, with nothing uncommitted. */
  root: string;
  /** The commit the change starts from. */
  baseSha: string;
  checks?: FactoryConfig['checks'];
  runCheck?: CheckRunner;
  scan?: TreeScan;
}

const notRun = (e: unknown): NotRun => ({
  outcome: 'not-run',
  reason: (e instanceof Error ? e.message : String(e)).split('\n')[0] as string,
});

const gitIn =
  (root: string) =>
  (...args: string[]): string =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 256 * 1024 * 1024,
    });

/**
 * Gather the evidence piece 16 judges: what happened to each secret the base commit had, and
 * whether the change's tests fail on the old code. Each half reports `not-run` with a reason when
 * it cannot be gathered; neither is ever reported as good by default. The checkout is put back as
 * it was found, also when a check throws.
 */
export async function gatherEvidence(input: EvidenceInput): Promise<Evidence> {
  const git = gitIn(input.root);
  let base: string;
  let head: string;
  let diff: string;
  try {
    base = git('rev-parse', '--verify', '--quiet', `${input.baseSha}^{commit}`).trim();
    head = git('rev-parse', '--verify', 'HEAD^{commit}').trim();
    diff = git('diff', '--no-ext-diff', '--no-textconv', base, head);
  } catch {
    const failed = notRun(`${input.baseSha} is not a commit in this checkout`);
    return { findings: failed, regression: failed };
  }
  const files = parseDiff(diff);

  let findings: Evidence['findings'];
  try {
    if (!input.scan) throw new Error('no secrets scan was configured');
    findings = compareFindings(input.scan(base), input.scan(head), addedLinesOf(files));
  } catch (e) {
    findings = notRun(e);
  }

  let regression: Evidence['regression'];
  try {
    const { tests, code } = splitChange(files);
    regression = classifyRegression(
      files,
      tests.length > 0 && code.length > 0
        ? await checksOnOldCode(git, { base, head, tests }, input)
        : undefined,
    );
  } catch (e) {
    regression = notRun(e);
  }
  return { findings, regression };
}

/** Run the configured checks on the base commit's code with the change's test files put in. */
async function checksOnOldCode(
  git: (...args: string[]) => string,
  at: { base: string; head: string; tests: string[] },
  input: EvidenceInput,
): Promise<CheckOutcome[]> {
  if (git('status', '--porcelain', '--untracked-files=no').trim() !== '')
    throw new Error('the checkout has uncommitted changes');
  if (!input.runCheck) throw new Error('no check runner was configured');
  let branch = '';
  try {
    branch = git('symbolic-ref', '--quiet', '--short', 'HEAD').trim();
  } catch {
    // Detached HEAD: go back to the commit.
  }
  try {
    git('checkout', '--quiet', '--detach', at.base);
    git('checkout', '--quiet', at.head, '--', ...at.tests);
    const outcomes: CheckOutcome[] = [];
    for (const check of input.checks ?? []) {
      const r = await input.runCheck(check.run);
      outcomes.push({ name: check.name, passed: r.code === 0 });
    }
    return outcomes;
  } finally {
    git('checkout', '--quiet', '--force', branch || at.head);
  }
}

/**
 * The real scan: gitleaks on the tree of one commit, exported to a temporary directory without its
 * `.gitleaksignore`, with `gitleaks:allow` ignored and the config of the base commit (or the
 * gitleaks defaults). The report is read from standard output and never written to disk.
 */
export function gitleaksTreeScan(
  root: string,
  baseSha: string,
  env: Record<string, string | undefined>,
): TreeScan {
  const git = gitIn(root);
  return (sha) => {
    const tmp = mkdtempSync(join(tmpdir(), 'sf-scan-'));
    try {
      const tree = join(tmp, 'tree');
      // Through a throwaway index, not `git archive`: an `export-ignore` attribute in the change
      // would leave a file out of an archive, and so out of the scan.
      const index = { cwd: root, env: { ...process.env, GIT_INDEX_FILE: join(tmp, 'index') } };
      execFileSync('git', ['read-tree', sha], index);
      execFileSync('git', ['checkout-index', '--all', `--prefix=${tree}/`], index);
      rmSync(join(tree, '.gitleaksignore'), { force: true });
      let config = '[extend]\nuseDefault = true\n';
      try {
        config = git('show', `${baseSha}:.gitleaks.toml`);
      } catch {
        // The base commit has no config: the defaults apply.
      }
      const configPath = join(tmp, 'config.toml');
      writeFileSync(configPath, config);
      let report: string;
      try {
        report = execFileSync(
          'gitleaks',
          [
            'dir',
            '--no-banner',
            '--ignore-gitleaks-allow',
            '--config',
            configPath,
            '--gitleaks-ignore-path',
            join(tmp, 'no-ignore-file'),
            '--report-format',
            'json',
            '--report-path',
            '-',
            '--exit-code',
            '0',
            tree,
          ],
          {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            maxBuffer: 256 * 1024 * 1024,
            env: { PATH: env['PATH'] ?? '/usr/bin:/bin', HOME: env['HOME'] ?? tmp },
          },
        );
      } catch (e) {
        const err = e as NodeJS.ErrnoException;
        throw new Error(
          err.code === 'ENOENT' ? 'gitleaks is not installed' : 'the gitleaks tree scan failed',
        );
      }
      return parseGitleaksReport(report, tree);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  };
}
