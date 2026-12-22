import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Step {
  uses?: string;
  run?: string;
  env?: Record<string, string>;
}
const action = parse(readFileSync(new URL('../action.yml', import.meta.url), 'utf8')) as {
  inputs: Record<string, { default?: string }>;
  outputs: Record<string, unknown>;
  runs: { using: string; steps: Step[] };
};

describe('AC-13 the composite action', () => {
  it('pins every action by commit SHA', () => {
    const uses = action.runs.steps.flatMap((s) => (s.uses ? [s.uses] : []));
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/);
  });

  it('has no input that could relax a rule', () => {
    expect(Object.keys(action.inputs).sort()).toEqual(['base', 'diff', 'needs-human']);
    expect(action.inputs['needs-human']?.default).toBe('warn');
  });

  it('passes inputs through env, never by interpolating them into a script', () => {
    for (const s of action.runs.steps) expect(s.run ?? '').not.toMatch(/\$\{\{\s*inputs\./);
  });

  it('fails on reject, and on needs-human only when asked to', () => {
    const script = action.runs.steps.map((s) => s.run ?? '').join('\n');
    expect(script).toMatch(/reject\)/);
    expect(script).toMatch(/needs-human\)/);
    expect(Object.keys(action.outputs).sort()).toEqual(['report', 'verdict']);
  });
});
