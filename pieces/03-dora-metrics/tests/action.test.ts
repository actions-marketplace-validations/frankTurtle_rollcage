import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseYamlConfig } from '@adl/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const ActionSchema = z.object({
  inputs: z.record(z.string(), z.object({ default: z.string().optional() })),
  outputs: z.record(z.string(), z.object({ value: z.string() })),
  runs: z.object({
    using: z.string(),
    steps: z.array(
      z.object({
        id: z.string().optional(),
        uses: z.string().optional(),
        run: z.string().optional(),
      }),
    ),
  }),
});

const here = dirname(fileURLToPath(import.meta.url));
const action = parseYamlConfig(ActionSchema, readFileSync(join(here, '..', 'action.yml'), 'utf8'));
const compute = action.runs.steps.find((s) => s.id === 'compute');

describe('composite action contract', () => {
  it('is a composite action that pins every external action by full commit SHA', () => {
    expect(action.runs.using).toBe('composite');
    const uses = action.runs.steps.flatMap((s) => (s.uses ? [s.uses] : []));
    for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/);
  });

  it('takes compare-at, a fixed since that overrides days, and a fixed until', () => {
    expect(action.inputs['compare-at']?.default).toBe('');
    expect(action.inputs['since']?.default).toBe('');
    expect(action.inputs['until']?.default).toBe('');
    expect(compute?.run).toContain('until=${DORA_UNTIL:-$(date -u +%F)}');
    expect(compute?.run).toContain('since=${DORA_SINCE:-$(date -u -d "$DORA_DAYS days ago" +%F)}');
    expect(compute?.run).toContain('args+=(--compare-at "$DORA_COMPARE_AT")');
  });

  it('exposes the report folder as an output', () => {
    expect(action.outputs['report-dir']?.value).toBe('${{ steps.compute.outputs.report-dir }}');
    expect(compute?.run).toContain('echo "report-dir=$DORA_OUT" >> "$GITHUB_OUTPUT"');
  });

  it('passes inputs through env vars, never interpolated into a script', () => {
    for (const s of action.runs.steps) if (s.run) expect(s.run).not.toContain('${{');
  });
});
