import { describe, expect, it } from 'vitest';
import { buildTools, type CheckRunner } from '../src/tools.js';
import { DEMO_REPO, demoConfig } from '../src/scenarios.js';
import { Workspace } from '../src/workspace.js';
import { manualClock } from 'escapement';

const ctx = { runId: 'r', stepId: 's', clock: manualClock(0) };
const setup = (checks: CheckRunner = async () => ({ code: 0, stdout: 'ok', stderr: '' })) => {
  const workspace = Workspace.inMemory(DEMO_REPO);
  return { workspace, tools: buildTools({ config: demoConfig(), workspace, runCheck: checks }) };
};

describe('factory tools', () => {
  it('has no shell, network, git or delete tool, and gates only the protected writer', () => {
    const { tools } = setup();
    expect(
      tools
        .list()
        .map((t) => t.name)
        .sort(),
    ).toEqual([
      'list_files',
      'read_file',
      'run_checks',
      'search_files',
      'show_diff',
      'write_file',
      'write_protected_file',
    ]);
    expect(
      tools
        .list()
        .filter((t) => t.requiresApproval)
        .map((t) => t.name),
    ).toEqual(['write_protected_file']);
    expect(
      tools
        .list()
        .filter((t) => t.readOnly)
        .map((t) => t.name)
        .sort(),
    ).toEqual(['list_files', 'read_file', 'search_files', 'show_diff']);
  });

  it('write_file refuses protected paths and points to the gated tool', async () => {
    const { tools, workspace } = setup();
    for (const path of [
      '.github/workflows/ci.yml',
      'factory.yaml',
      'policy/x.rego',
      '.claude/settings.json',
      'package.json',
      '.gitleaksignore',
      '.gitleaks.toml',
      'services/api/.gitleaks.toml',
      '.gitattributes',
    ]) {
      const r = await tools.invoke(
        { id: '1', name: 'write_file', args: { path, content: 'x' } },
        ctx,
      );
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).toContain('write_protected_file');
    }
    expect(workspace.changes()).toEqual({});
    const okWrite = await tools.invoke(
      { id: '2', name: 'write_file', args: { path: 'src/new.ts', content: 'x' } },
      ctx,
    );
    expect(okWrite.ok).toBe(true);
    const outside = await tools.invoke(
      { id: '3', name: 'write_file', args: { path: '../x', content: 'x' } },
      ctx,
    );
    expect(outside.ok).toBe(false);
  });

  it('write_protected_file writes only protected paths (it runs only after approval)', async () => {
    const { tools, workspace } = setup();
    const notProtected = await tools.invoke(
      {
        id: '1',
        name: 'write_protected_file',
        args: { path: 'src/a.ts', content: 'x', reason: 'r' },
      },
      ctx,
    );
    expect(notProtected.ok).toBe(false);
    const r = await tools.invoke(
      {
        id: '2',
        name: 'write_protected_file',
        args: { path: 'package.json', content: '{}', reason: 'r' },
      },
      ctx,
    );
    expect(r.ok).toBe(true);
    expect(workspace.changes()).toEqual({ 'package.json': '{}' });
  });

  it('reads, searches, lists, diffs and runs checks', async () => {
    const calls: string[][] = [];
    const { tools } = setup(async (argv) => {
      calls.push([...argv]);
      return { code: 1, stdout: 'x'.repeat(5000), stderr: '', error: 'boom' };
    });
    expect(
      await tools.invoke({ id: '1', name: 'read_file', args: { path: 'README.md' } }, ctx),
    ).toMatchObject({ ok: true, value: '# demo\n' });
    expect(
      await tools.invoke({ id: '2', name: 'search_files', args: { query: 'greet' } }, ctx),
    ).toMatchObject({ ok: true });
    expect(await tools.invoke({ id: '3', name: 'list_files', args: {} }, ctx)).toMatchObject({
      ok: true,
    });
    expect(await tools.invoke({ id: '4', name: 'show_diff', args: {} }, ctx)).toMatchObject({
      ok: true,
      value: '(no changes yet)',
    });
    const checks = await tools.invoke({ id: '5', name: 'run_checks', args: {} }, ctx);
    expect(calls).toEqual([['pnpm', 'test']]);
    const [first] = (checks as unknown as { value: { passed: boolean; output: string }[] }).value;
    expect(first?.passed).toBe(false);
    expect(first?.output.startsWith('...')).toBe(true);
  });
});
