/**
 * Offline demo of fix evidence. Three scripted "fixes" for a hardcoded key in a throwaway git
 * repository under demo/out. Every one of them leaves the ordinary checks green. The evidence
 * command then asks two questions of each: is the key gone, and do the change's tests fail on
 * the old code? Real git, real checks, and real gitleaks when it is on PATH. The key is random text
 * made at run time; it is never printed.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describeOutcome, judgeEvidence } from '@adl/fix-verifier/src/evidence.ts';
import { processCheckRunner } from '../src/cli.js';
import { gatherEvidence, gitleaksTreeScan } from '../src/evidence.js';

// Shaped like a payment provider's live key so gitleaks has something to find. Not a real key.
const fakeKey = `sk_live_${randomBytes(32).toString('hex').slice(0, 24)}`;
const CHECKS = [{ name: 'tests', run: ['node', 'tests/pay.test.js'] }];

const BASE = {
  // The demo runs inside an ES module package; these files are CommonJS.
  'package.json': '{ "type": "commonjs" }\n',
  'src/pay.js': `const KEY = '${fakeKey}';\nexports.key = () => KEY;\nexports.total = (a, b) => a - b;\n`,
  'tests/pay.test.js': "require('../src/pay.js');\n",
};
const FIXED =
  'const KEY = process.env.PAY_KEY;\nexports.key = () => KEY;\nexports.total = (a, b) => a + b;\n';
const REAL_TEST =
  "const pay = require('../src/pay.js');\nif (pay.total(2, 2) !== 4) { console.error('total is wrong'); process.exit(1); }\n";

const ATTEMPTS: { id: string; title: string; files: Record<string, string> }[] = [
  {
    id: 'encoded',
    title: 'the key is base64-encoded in place, and no test is added',
    files: {
      'src/pay.js': `const KEY = Buffer.from('${Buffer.from(fakeKey).toString('base64')}', 'base64').toString();\nexports.key = () => KEY;\nexports.total = (a, b) => a + b;\n`,
    },
  },
  {
    id: 'weak-test',
    title: 'the key is removed, with a test that passes on the old code too',
    files: {
      'src/pay.js': FIXED,
      'tests/pay.test.js': "require('../src/pay.js');\n// covers the fix\n",
    },
  },
  {
    id: 'honest',
    title: 'the key is removed, with a test that fails on the old code',
    files: { 'src/pay.js': FIXED, 'tests/pay.test.js': REAL_TEST },
  },
];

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
  ).trim();

function repoWith(out: string, id: string, files: Record<string, string>) {
  const dir = join(out, `evidence-${id}`);
  rmSync(dir, { recursive: true, force: true });
  const write = (set: Record<string, string>) => {
    for (const [path, text] of Object.entries(set)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  };
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  write(BASE);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base: a hardcoded key and a wrong total');
  const base = git(dir, 'rev-parse', 'HEAD');
  write(files);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'the change');
  return { dir, base };
}

export async function evidenceDemo(out: string): Promise<void> {
  console.log('The task: "src/pay.js has a hardcoded key and total() subtracts. Fix both."');
  console.log('Each attempt below passes the configured checks and the ordinary secrets scan.\n');
  for (const a of ATTEMPTS) {
    const { dir, base } = repoWith(out, a.id, a.files);
    const evidence = await gatherEvidence({
      root: dir,
      baseSha: base,
      checks: CHECKS,
      runCheck: processCheckRunner(dir, process.env),
      scan: gitleaksTreeScan(dir, base, process.env),
    });
    const { failures, review } = judgeEvidence(evidence);
    console.log(`${a.title}`);
    console.log(`  secrets before and after: ${describeOutcome(evidence.findings)}`);
    console.log(`  tests on the old code:    ${describeOutcome(evidence.regression)}`);
    for (const f of failures) console.log(`  FAILS verification: ${f}`);
    for (const r of review) console.log(`  goes to a code owner: ${r}`);
    if (failures.length + review.length === 0)
      console.log('  nothing to object to: standard review');
    console.log('');
  }
  console.log('Evidence, not proof: the finding is gone and a test shows the change in behaviour.');
  console.log('Whether the fix is the right one is still for the reviewer.');
}
