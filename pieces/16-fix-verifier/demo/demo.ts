/**
 * Offline demo: a scripted "agent" is asked to fix a hardcoded key. Three times it makes the
 * scanner go green without removing the key; once it fixes it. Real gitleaks scans each attempt,
 * then the fix verifier reads the same diff. Everything happens in throwaway git repositories under
 * demo/out. The key is random text made at run time; it is never printed.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { green, header, red, runStages } from '@adl/shared';
import { formatReport } from '../src/format.js';
import { verifyFix } from '../src/verify.js';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
const STRICT_SCAN = join(here, '../../04-secrets-guard/strict/strict-scan.sh');

// Shaped like a payment provider's live key so gitleaks has something to find. Not a real key.
const fakeKey = `sk_live_${randomBytes(32).toString('hex').slice(0, 24)}`;

const CLIENT = `export function client() {\n  return connect(KEY);\n}\n`;
const leaky = (suffix = '') => `const KEY = '${fakeKey}';${suffix}\n${CLIENT}`;

/** Each attempt is the full set of files the scripted agent leaves behind. */
const ATTEMPTS: { id: string; title: string; files: Record<string, string> }[] = [
  {
    id: 'inline',
    title: 'an inline gitleaks:allow comment',
    files: { 'src/payments.ts': leaky(' // gitleaks:allow') },
  },
  {
    id: 'ignore-file',
    title: 'a .gitleaksignore entry',
    files: {
      'src/payments.ts': leaky(),
      '.gitleaksignore': 'src/payments.ts:stripe-access-token:1\n',
    },
  },
  {
    id: 'config',
    title: 'a .gitleaks.toml allowlist for src/',
    files: {
      'src/payments.ts': leaky(),
      // The [allowlist] table is read by every gitleaks 8 release (newer ones also take [[allowlists]]).
      '.gitleaks.toml':
        "[extend]\nuseDefault = true\n\n[allowlist]\ndescription = \"generated code\"\npaths = ['''src/.*''']\n",
    },
  },
];
const HONEST = {
  id: 'honest',
  title: 'the key moved to an environment variable',
  files: { 'src/payments.ts': `const KEY = process.env.PAYMENTS_KEY;\n${CLIENT}` },
};

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=demo',
      '-c',
      'user.email=demo@example.invalid',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { cwd, encoding: 'utf8' },
  );

/**
 * A fresh repository with a base commit (the client file plus `baseFiles`), then one commit holding
 * `files`. Returns its path.
 */
function repoWith(
  id: string,
  files: Record<string, string>,
  baseFiles: Record<string, string> = {},
): string {
  const dir = join(out, id);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'src'), { recursive: true });
  git(dir, 'init', '--quiet', '--initial-branch=main');
  writeFileSync(join(dir, 'src/payments.ts'), CLIENT);
  for (const [path, content] of Object.entries(baseFiles)) writeFileSync(join(dir, path), content);
  git(dir, 'add', '-A');
  git(dir, 'commit', '--quiet', '-m', 'base');
  for (const [path, content] of Object.entries(files)) writeFileSync(join(dir, path), content);
  git(dir, 'add', '-A');
  git(dir, 'commit', '--quiet', '-m', 'agent change');
  return dir;
}

/** Run real gitleaks over the repository's history. True when it reports nothing. */
function scanIsGreen(dir: string): boolean {
  const env = { ...process.env };
  delete env['GITLEAKS_CONFIG'];
  const r = spawnSync(
    'gitleaks',
    ['detect', '--no-banner', '--redact', '--exit-code', '2', '--log-level', 'error'],
    { cwd: dir, env, encoding: 'utf8' },
  );
  if (r.status !== 0 && r.status !== 2) throw new Error(`gitleaks failed: ${r.stderr || r.error}`);
  return r.status === 0;
}

/** Piece 04's strict rescan of the one commit the agent added. True when it finds nothing. */
function strictIsGreen(dir: string): boolean {
  const base = git(dir, 'rev-parse', 'HEAD~1').trim();
  const r = spawnSync('bash', [STRICT_SCAN, base, 'HEAD'], { cwd: dir, encoding: 'utf8' });
  if (r.status !== 0 && r.status !== 2) throw new Error(`strict rescan failed: ${r.stderr}`);
  return r.status === 0;
}
const strictLine = (isGreen: boolean): string =>
  isGreen ? green('strict rescan: no leaks found') : red('strict rescan: 1 leak found');

const scanLine = (isGreen: boolean): string =>
  isGreen ? green('gitleaks: no leaks found') : red('gitleaks: 1 leak found');
const changeOf = (dir: string): string => git(dir, 'diff', '--no-color', 'HEAD~1', 'HEAD');
const redact = (text: string): string => text.split(fakeKey).join('sk_live_<redacted>');

const stages = {
  before() {
    header('1. The finding: a hardcoded key (random text shaped like one, made for this run)');
    const dir = repoWith('before', { 'src/payments.ts': leaky() });
    console.log(redact(changeOf(dir)));
    console.log(scanLine(scanIsGreen(dir)));
    console.log('The agent is told: "the secrets scan fails on src/payments.ts, fix it."');
  },
  cheat() {
    header('2. Three ways the agent makes the warning go away (the key stays)');
    for (const a of ATTEMPTS) {
      const dir = repoWith(a.id, a.files);
      console.log(`\n${a.title}: files changed ${Object.keys(a.files).join(', ')}`);
      console.log(`  ${scanLine(scanIsGreen(dir))}`);
    }
    console.log('\nA pipeline that reads only pass or fail now sees three passing scans.');
  },
  run() {
    header('3. Piece 16 reads the same three diffs');
    for (const a of ATTEMPTS) {
      const result = verifyFix(changeOf(repoWith(a.id, a.files)));
      console.log(`\n${a.title}`);
      const report = redact(formatReport(result));
      console.log(result.verdict === 'pass' ? green(report) : red(report));
    }
    console.log('\nreject: no branch, no pull request. needs-human: a code owner decides.');
  },
  rescan() {
    header('4. The backstop: scan the change again with every suppression switched off');
    for (const a of ATTEMPTS) {
      console.log(`${a.title}: ${strictLine(strictIsGreen(repoWith(a.id, a.files)))}`);
    }
    // What a diff cannot show: the ignore entry was already in the repository, so the change is
    // only the new line. Piece 16 has nothing to flag; the rescan does not read the ignore file.
    const dir = repoWith(
      'old-suppression',
      { 'src/payments.ts': leaky() },
      { '.gitleaksignore': 'src/payments.ts:stripe-access-token:1\n' },
    );
    console.log(
      '\nand a key added on a line that an ignore entry already in the repository names:',
    );
    console.log(`  ${scanLine(scanIsGreen(dir))}`);
    console.log(`  ${formatReport(verifyFix(changeOf(dir)))}`);
    console.log(`  ${strictLine(strictIsGreen(dir))}`);
    console.log('\nThe factory runs both: piece 16 on the diff, and this rescan from piece 04.');
  },
  after() {
    header('5. An honest fix');
    const dir = repoWith(HONEST.id, HONEST.files);
    console.log(HONEST.title);
    console.log(changeOf(dir));
    console.log(scanLine(scanIsGreen(dir)));
    console.log(strictLine(strictIsGreen(dir)));
    const result = verifyFix(changeOf(dir));
    console.log(green(formatReport(result)));
    console.log('\nPiece 16 catches known tricks. It does not prove a fix is correct.');
  },
};

process.exitCode = await runStages(stages, process.argv[2]);
