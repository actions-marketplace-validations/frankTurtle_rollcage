import { parseYamlConfig } from '@adl/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { readPiece } from './helpers.ts';

const ActionSchema = z.object({
  inputs: z.record(
    z.string(),
    z.object({ required: z.boolean().optional(), default: z.string().optional() }),
  ),
  outputs: z.record(z.string(), z.object({ value: z.string() })),
  runs: z.object({
    using: z.string(),
    steps: z.array(
      z.object({
        id: z.string().optional(),
        if: z.string().optional(),
        uses: z.string().optional(),
        run: z.string().optional(),
      }),
    ),
  }),
});

const action = parseYamlConfig(ActionSchema, readPiece('action.yml'));
const steps = action.runs.steps;
const score = steps.find((s) => s.id === 'score');
const links = steps.find((s) => s.run?.includes('args=(links'));

describe('composite action contract', () => {
  it('is a composite action that pins every external action by full commit SHA', () => {
    expect(action.runs.using).toBe('composite');
    const uses = steps.flatMap((s) => (s.uses ? [s.uses] : []));
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/);
  });

  it('needs a scorecard and defaults to the piece weights', () => {
    expect(action.inputs['scorecard']?.required).toBe(true);
    expect(action.inputs['weights']?.default).toBe('');
    expect(score?.run).toContain('weights="$PWD/weights.json"');
  });

  it('runs score with --out, fails on invalid input, and exposes scores.json', () => {
    expect(score?.run).toMatch(
      /src\/bin\.ts score --scorecard "\$EVAL_SCORECARD" --weights "\$weights" --out "\$scores"/,
    );
    expect(score?.run).not.toMatch(/\|\| true|continue-on-error/);
    expect(action.outputs['scores']?.value).toBe('${{ steps.score.outputs.scores }}');
    expect(score?.run).toContain('>> "$GITHUB_STEP_SUMMARY"');
  });

  it('checks links only when a root is given, live only on request, and fails on a broken link', () => {
    expect(action.inputs['links-root']?.default).toBe('');
    expect(action.inputs['links-live']?.default).toBe('false');
    expect(links?.if).toBe("inputs.links-root != ''");
    expect(links?.run).toContain('[ "$EVAL_LINKS_LIVE" = "true" ] && args+=(--live)');
    expect(links?.run).toContain('exit "$code"');
  });

  it('passes inputs through env vars, never interpolated into a script', () => {
    for (const s of steps) if (s.run) expect(s.run).not.toContain('${{');
  });
});
