import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBicepCompiler, findBicepFiles } from '../src/bicep.js';
import { runCli } from '../src/cli.js';
import { createConftestRunner, defaultExec, type ExecFn } from '../src/conftest.js';
import { collector, EXAMPLES, POLICY_DIR } from './helpers.js';

const BICEP = join(EXAMPLES, 'bicep');
const IGNORE = /(^|\/)(node_modules|\.git)(\/|$)/;
const enoent = () => Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });

describe('findBicepFiles', () => {
  it('finds entry points and leaves out files used as local modules', () => {
    const files = findBicepFiles([BICEP], IGNORE).map((f) => f.replace(`${BICEP}/`, ''));
    expect(files).toEqual(['fixed.bicep', 'module-violation.bicep', 'violations.bicep']);
  });

  it('takes a single file path as is', () => {
    expect(findBicepFiles([join(BICEP, 'modules/storage.bicep')], IGNORE)).toHaveLength(1);
  });
});

describe('createBicepCompiler', () => {
  const file = join(BICEP, 'fixed.bicep');

  it('compiles with bicep and maps the output back to the source', async () => {
    const calls: string[][] = [];
    const exec: ExecFn = async (cmd, args) => {
      calls.push([cmd, ...args]);
      return { stdout: '', stderr: '', code: 0 };
    };
    const { outputs, sourceOf } = await createBicepCompiler(exec).compile([file], IGNORE);
    expect(calls[0]?.slice(0, 3)).toEqual(['bicep', 'build', file]);
    expect(sourceOf.get(outputs[0] ?? '')).toBe(file);
  });

  it('falls back to az bicep when the bicep CLI is missing', async () => {
    const calls: string[] = [];
    const exec: ExecFn = async (cmd) => {
      calls.push(cmd);
      if (cmd === 'bicep') throw enoent();
      return { stdout: '', stderr: '', code: 0 };
    };
    await createBicepCompiler(exec).compile([file], IGNORE);
    expect(calls).toEqual(['bicep', 'az']);
  });

  it('fails closed when nothing can compile, or a file does not compile', async () => {
    const none: ExecFn = async () => {
      throw enoent();
    };
    await expect(createBicepCompiler(none).compile([file], IGNORE)).rejects.toThrow(
      /neither bicep nor az/,
    );
    const broken: ExecFn = async () => ({ stdout: '', stderr: 'BCP018 syntax', code: 1 });
    await expect(createBicepCompiler(broken).compile([file], IGNORE)).rejects.toThrow(/BCP018/);
  });

  it('does nothing when there is no Bicep', async () => {
    const exec: ExecFn = async () => {
      throw new Error('should not run');
    };
    expect((await createBicepCompiler(exec).compile([POLICY_DIR], IGNORE)).outputs).toEqual([]);
  });
});

const hasTools =
  spawnSync('conftest', ['--version']).status === 0 &&
  spawnSync('bicep', ['--version']).status === 0;

// Real bicep and conftest: the same path an Azure Pipelines or GitHub Actions run takes.
describe.skipIf(!hasTools)('Bicep under real bicep and conftest', () => {
  async function gate(path: string) {
    const io = collector();
    const code = await runCli(['check', '--json', '--policy', POLICY_DIR, path], {
      env: {},
      out: (t) => io.out.push(t),
      err: (t) => io.err.push(t),
      runner: createConftestRunner(),
      bicep: createBicepCompiler(defaultExec),
      createLlm: () => {
        throw new Error('the model is not used here');
      },
    });
    return { code, report: JSON.parse(io.text() || '{}'), stderr: io.err.join('\n') };
  }

  it('violations.bicep fails PG007, PG008 and PG009, reported against the .bicep file', async () => {
    const { code, report } = await gate(join(BICEP, 'violations.bicep'));
    expect(code).toBe(1);
    const ids = report.violations.map((v: { ruleId: string }) => v.ruleId).sort();
    expect(ids).toEqual(['PG007', 'PG007', 'PG007', 'PG008', 'PG008', 'PG009', 'PG009']);
    expect(report.violations[0].file).toBe(join(BICEP, 'violations.bicep'));
  });

  it('fixed.bicep passes', async () => {
    const { code, report } = await gate(join(BICEP, 'fixed.bicep'));
    expect(code).toBe(0);
    expect(report.violations).toEqual([]);
  });

  it('a finding inside a module fails its parent once', async () => {
    const { code, report } = await gate(join(BICEP, 'module-violation.bicep'));
    expect(code).toBe(1);
    expect(report.violations).toHaveLength(1);
  });
});
