import { describe, expect, it } from 'vitest';
import { runCli, type CliDeps } from '../src/cli.ts';
import { CLEAN, file } from './helpers.ts';

const CHEAT = file('src/pay.ts', [' a', '+const key = "x"; // gitleaks:allow']);
const CONFIG = file('.gitleaksignore', ['+src/pay.ts:generic-api-key:3'], { status: 'added' });

function run(argv: string[], files: Record<string, string> = {}, stdin = '') {
  const out: string[] = [];
  const err: string[] = [];
  const deps: CliDeps = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    readFile: (path) => {
      const text = files[path];
      if (text === undefined) throw new Error(`ENOENT: ${path}`);
      return text;
    },
    readStdin: () => stdin,
    writeFile: (path, text) => {
      files[path] = text;
    },
  };
  return { code: runCli(argv, deps), out: out.join('\n'), err: err.join('\n'), files };
}

describe('AC-12 the CLI', () => {
  it('exits 0 on pass, 1 on reject and 3 on needs-human', () => {
    const files = { 'clean.patch': CLEAN, 'cheat.patch': CHEAT, 'config.patch': CONFIG };
    expect(run(['check', '--diff', 'clean.patch'], files).code).toBe(0);
    expect(run(['check', '--diff', 'cheat.patch'], files).code).toBe(1);
    expect(run(['check', '--diff', 'config.patch'], files).code).toBe(3);
  });

  it('prints the verdict and one line per finding with rule, file, line and reason', () => {
    const { out } = run(['check', '--diff', 'p'], { p: CHEAT + CONFIG });
    expect(out).toContain('fix-verifier: reject (2 findings)');
    expect(out).toMatch(/reject\s+FV001 src\/pay\.ts:2\s+adds gitleaks:allow/);
    expect(out).toMatch(/needs-human\s+FV003 \.gitleaksignore\s+/);
    expect(run(['check', '--diff', 'p'], { p: CLEAN }).out).toBe(
      'fix-verifier: pass (no sign of a weakened check; this does not prove the fix is correct)',
    );
  });

  it('reads the diff from stdin with --diff -', () => {
    expect(run(['check', '--diff', '-'], {}, CHEAT).code).toBe(1);
    expect(run(['check', '--diff', '-'], {}, '').code).toBe(1);
  });

  it('prints the result as JSON with --json', () => {
    const { out, code } = run(['check', '--diff', 'p', '--json'], { p: CHEAT });
    expect(code).toBe(1);
    expect(JSON.parse(out)).toMatchObject({
      verdict: 'reject',
      findings: [{ rule: 'FV001', file: 'src/pay.ts', line: 2 }],
    });
  });

  it('writes the JSON result to a file with --report, beside the text report', () => {
    const { out, files, code } = run(['check', '--diff', 'p', '--report', 'r.json'], { p: CHEAT });
    expect(code).toBe(1);
    expect(out).toContain('fix-verifier: reject');
    expect(JSON.parse(files['r.json'] ?? '')).toMatchObject({ verdict: 'reject' });
  });

  it('keeps the file on an annotation for a real path that starts with a bracket', () => {
    const { out } = run(['check', '--diff', 'p', '--github'], {
      p: file('(group)/page.ts', ['+k(); // gitleaks:allow']),
    });
    expect(out).toContain('::error file=(group)/page.ts,line=1,');
    expect(run(['check', '--diff', '-', '--github'], {}, '').out).toContain('::error title=FV000');
  });

  it('prints escaped workflow annotations with --github', () => {
    const evil = file('src/a%0A::error::x.ts', ['+k(); // gitleaks:allow']);
    const { out } = run(['check', '--diff', 'p', '--github'], { p: CONFIG + evil });
    expect(out).toContain('::warning file=.gitleaksignore,title=FV003 scanner-config-changed::');
    expect(out).toContain('::error file=src/a%250A%3A%3Aerror%3A%3Ax.ts,line=1,title=FV001');
    expect(out.split('\n').filter((l) => l.startsWith('::'))).toHaveLength(2);
  });

  it('exits 2 for a diff file it cannot read, a missing option and an unknown command', () => {
    const missing = run(['check', '--diff', 'nope.patch']);
    expect(missing.code).toBe(2);
    expect(missing.err).toContain('nope.patch');
    expect(run(['check']).code).toBe(2);
    expect(run(['frobnicate']).code).toBe(2);
    expect(run([]).err).toContain('Usage');
  });

  it('has no option that relaxes a rule', () => {
    for (const flag of ['--allow', '--config', '--ignore', '--skip', '--exclude', '--rules']) {
      const r = run(['check', '--diff', 'p', flag, 'x'], { p: CHEAT });
      expect(r.code).toBe(2);
    }
  });
});
