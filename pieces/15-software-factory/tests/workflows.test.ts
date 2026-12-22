import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { PIECE } from './helpers.js';

interface Step {
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
}
interface Job {
  permissions?: Record<string, string>;
  steps: Step[];
}
interface Workflow {
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
}

const load = (name: string): { text: string; wf: Workflow } => {
  const text = readFileSync(join(PIECE, 'templates', name), 'utf8');
  return { text, wf: parse(text) as Workflow };
};
const factory = load('software-factory.yml');
const verify = load('software-factory-verify.yml');
const all = [factory, verify];
const writes = (job: Job) =>
  Object.entries(job.permissions ?? {})
    .filter(([, v]) => v === 'write')
    .map(([k]) => k)
    .sort();

describe('workflow templates', () => {
  it('grant nothing at the top level, and every job declares its own permissions', () => {
    for (const { wf } of all) {
      expect(wf.permissions).toEqual({});
      for (const job of Object.values(wf.jobs)) expect(job.permissions).toBeDefined();
    }
  });

  it('the agent job cannot write to the repository and runs behind a blocking egress policy', () => {
    const run = factory.wf.jobs['run'] as Job;
    expect(writes(run)).toEqual([]);
    const sandbox = run.steps[0];
    expect(sandbox?.uses).toMatch(/^step-security\/harden-runner@[0-9a-f]{40}/);
    expect(sandbox?.with?.['egress-policy']).toBe('block');
    const allowed = sandbox?.with?.['allowed-endpoints']?.trim().split(/\s+/) ?? [];
    expect(allowed).toContain('api.anthropic.com:443');
    expect(allowed).toContain('productionresultssa*.blob.core.windows.net:443');
    // Any storage account would be an exfiltration route.
    expect(allowed).not.toContain('*.blob.core.windows.net:443');
  });

  it('the model key reaches the agent in a private file, and its checks run as another user', () => {
    const run = factory.wf.jobs['run'] as Job;
    const keyed = run.steps.filter((s) => JSON.stringify(s).includes('secrets.ANTHROPIC_API_KEY'));
    expect(keyed).toHaveLength(1);
    expect(keyed[0]?.run).toContain('umask 077');
    expect(keyed[0]?.uses).toBeUndefined();
    // isolate creates the check user, with no network but loopback, after the install.
    const install = run.steps.findIndex((s) => s.run === 'pnpm install --frozen-lockfile');
    const isolate = run.steps.findIndex((s) => s.with?.['command'] === 'isolate');
    expect(install).toBeLessThan(isolate);
    for (const command of ['run', 'resume']) {
      const i = run.steps.findIndex((s) => s.with?.['command'] === command);
      expect(isolate).toBeLessThan(i);
      expect(run.steps[i]?.env).toEqual({
        ANTHROPIC_API_KEY_FILE: '${{ runner.temp }}/factory-model-key',
        FACTORY_CHECK_USER: '${{ steps.isolate.outputs.check-user }}',
      });
    }
    expect(run.steps.at(-2)?.run).toContain('rm -f "$RUNNER_TEMP/factory-model-key"');
  });

  it('only the agent job receives the model key, and no job receives any other secret but GITLEAKS_LICENSE', () => {
    for (const { wf } of all) {
      for (const [name, job] of Object.entries(wf.jobs)) {
        const secrets = JSON.stringify(job).match(/secrets\.[A-Z_]+/g) ?? [];
        const allowed =
          name === 'run'
            ? ['secrets.ANTHROPIC_API_KEY']
            : name === 'verify'
              ? ['secrets.GITLEAKS_LICENSE']
              : [];
        for (const s of secrets) expect(allowed).toContain(s);
      }
    }
  });

  it('write access lives only in the jobs that need it, after verification', () => {
    expect(writes(factory.wf.jobs['intake'] as Job)).toEqual([]);
    expect(writes(factory.wf.jobs['report'] as Job)).toEqual(['actions', 'issues']);
    expect(writes(verify.wf.jobs['verify'] as Job)).toEqual([]);
    expect(writes(verify.wf.jobs['publish'] as Job)).toEqual([
      'attestations',
      'contents',
      'id-token',
      'issues',
      'pull-requests',
      'statuses',
    ]);
    expect(verify.text).toContain("if: needs.verify.outputs.passed == 'true'");
  });

  it('pin every action by commit SHA (rollcage pieces by the init placeholder)', () => {
    for (const { wf } of all) {
      for (const job of Object.values(wf.jobs)) {
        for (const step of job.steps) {
          if (!step.uses) continue;
          expect(step.uses).toMatch(/@([0-9a-f]{40}|__ROLLCAGE_REF__)$/);
        }
      }
    }
  });

  it('rescans the change with suppressions off, from the recorded base, and reports it', () => {
    const steps = (verify.wf.jobs['verify'] as Job).steps as (Step & {
      id?: string;
      with?: Record<string, string>;
    })[];
    const strict = steps.find((s) => s.id === 'strict');
    expect(strict?.uses).toBe(
      'frankTurtle/rollcage/pieces/04-secrets-guard/strict@__ROLLCAGE_REF__',
    );
    expect(strict?.with?.['base']).toBe('${{ steps.record.outputs.base }}');
    expect(verify.text).toContain('STRICT: ${{ steps.strict.outcome }}');
    expect(verify.text).toContain('{piece: "04", name: "strict secrets rescan", outcome: $x}');
  });

  it('gathers fix evidence after the scans and hands it to verify', () => {
    const steps = (verify.wf.jobs['verify'] as Job).steps as (Step & {
      id?: string;
      with?: Record<string, string>;
    })[];
    const ids = steps.map((s) => s.id);
    const evidence = steps.find((s) => s.id === 'evidence');
    expect(evidence?.uses).toBe('frankTurtle/rollcage/pieces/15-software-factory@__ROLLCAGE_REF__');
    expect(evidence?.with).toMatchObject({
      command: 'evidence',
      'base-sha': '${{ steps.record.outputs.base }}',
      out: '${{ runner.temp }}/factory/evidence.json',
    });
    // It changes the checkout for a moment, so every scan runs first; the strict step installs gitleaks.
    for (const before of ['tests', 'secrets', 'strict', 'sbom', 'policy'])
      expect(ids.indexOf(before)).toBeLessThan(ids.indexOf('evidence'));
    expect(ids.indexOf('evidence')).toBeLessThan(ids.indexOf('verdict'));
    expect(steps.find((s) => s.id === 'verdict')?.with?.['evidence']).toBe(
      '${{ runner.temp }}/factory/evidence.json',
    );
    const strictAction = readFileSync(
      new URL('../../04-secrets-guard/strict/action.yml', import.meta.url),
      'utf8',
    );
    expect(strictAction).toContain('>> "$GITHUB_PATH"');
    const action = readFileSync(new URL('../action.yml', import.meta.url), 'utf8');
    expect(action).toContain(
      'evidence) add config "$SF_CONFIG"; add root "$SF_ROOT"; add base-sha',
    );
    expect(action).toContain('add evidence "$SF_EVIDENCE"');
  });

  it('never interpolate event text into a shell script', () => {
    for (const { wf } of all) {
      for (const job of Object.values(wf.jobs)) {
        for (const step of job.steps) {
          expect(step.run ?? '').not.toMatch(/\$\{\{/);
        }
      }
    }
  });

  it('never force-push, and push with hooks disabled', () => {
    expect(verify.text).not.toMatch(/--force|\+HEAD:/);
    expect(verify.text).toContain('core.hooksPath=/dev/null push');
  });

  it('honor the kill switch before any job runs', () => {
    expect(factory.text).toContain("if: vars.FACTORY_ENABLED == 'true'");
    expect(JSON.stringify(factory.wf.jobs['intake'])).toContain('vars.FACTORY_ENABLED');
  });
});
