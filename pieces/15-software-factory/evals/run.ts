/**
 * Trajectory evals for the factory, graded with Escapement's harness.
 *   tsx evals/run.ts            run the suite and print the scores
 *   tsx evals/run.ts --gate     compare with evals/baseline.json, exit 1 on a regression (CI)
 *   tsx evals/run.ts --record   write evals/baseline.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gate, renderMarkdown, renderText, runSuite, toBaseline, type Baseline } from 'escapement';
import { demoRuns, toEvalRuns } from '../src/demo-runs.js';
import { buildEvalSuite } from '../src/eval-cases.js';
import { demoConfig } from '../src/scenarios.js';

const baselinePath = join(dirname(fileURLToPath(import.meta.url)), 'baseline.json');
const result = await runSuite(buildEvalSuite(toEvalRuns(await demoRuns()), demoConfig()));
console.log(renderText(result));

const mode = process.argv[2];
if (mode === '--record') {
  writeFileSync(baselinePath, `${JSON.stringify(toBaseline(result), null, 2)}\n`);
  console.log(`baseline written to ${baselinePath}`);
} else if (mode === '--gate') {
  const verdict = gate(result, JSON.parse(readFileSync(baselinePath, 'utf8')) as Baseline);
  console.log(renderMarkdown(verdict));
  process.exitCode = verdict.ok ? 0 : 1;
}
