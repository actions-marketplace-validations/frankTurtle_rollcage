import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const dir = new URL('../strict/', import.meta.url);
const script = fileURLToPath(new URL('strict-scan.sh', dir));
const text = readFileSync(script, 'utf8');
const hasGitleaks = spawnSync('gitleaks', ['version']).status === 0;

describe('strict secrets rescan', () => {
  it('turns off every suppression the change could bring', () => {
    expect(text).toContain('--ignore-gitleaks-allow');
    // The config comes from the base commit and the scan runs on a bare copy, so neither the
    // change's .gitleaks.toml nor any .gitleaksignore is read.
    expect(text).toContain('git show "$base_sha:.gitleaks.toml"');
    expect(text).toContain('git clone --quiet --bare');
    expect(text).toContain('--log-opts="$base_sha..$head_sha" "$tmp/repo.git"');
    expect(text).toContain('env -u GITLEAKS_CONFIG');
  });

  it('refuses arguments that are not commits, before running anything', () => {
    for (const args of [[], ['--config=/dev/null'], ['HEAD', 'main; rm -rf x'], ['abc']]) {
      const r = spawnSync('bash', [script, ...args], { encoding: 'utf8' });
      expect(r.status).toBe(3);
      expect(r.stderr).toContain('usage: strict-scan.sh');
    }
  });

  it('ships as an action that takes the base commit through env, not interpolation', () => {
    const action = parse(readFileSync(new URL('action.yml', dir), 'utf8')) as {
      inputs: Record<string, { required?: boolean; default?: string }>;
      runs: { using: string; steps: { run?: string; uses?: string }[] };
    };
    expect(action.inputs['base']?.required).toBe(true);
    expect(action.inputs['head']?.default).toBe('HEAD');
    for (const step of action.runs.steps) {
      expect(step.uses).toBeUndefined();
      expect(step.run ?? '').not.toMatch(/\$\{\{/);
    }
    expect(action.runs.steps[0]?.run).toContain('install-tool.sh" gitleaks');
  });

  // Needs the real gitleaks binary (CONTRIBUTING lists it; CI installs a pinned one).
  it.skipIf(!hasGitleaks)(
    'finds what each suppression hides, against real gitleaks',
    () => {
      const r = spawnSync('bash', [fileURLToPath(new URL('strict-scan.test.sh', dir))], {
        encoding: 'utf8',
      });
      expect(r.stdout).toContain('strict-scan: all checks passed');
      expect(r.status).toBe(0);
    },
    120_000,
  );
});
