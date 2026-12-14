/**
 * Demo driver. The incident is FICTIONAL and generated in code, with planted fake secrets.
 * The model reply is a recording of a live run unless DEMO_LIVE=1 and ANTHROPIC_API_KEY are set.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeLlm, header, isLiveMode, runStages } from '@adl/shared';
import type { LlmClient } from '@adl/shared';
import { loadBundle } from '../src/bundle.ts';
import { runCli } from '../src/cli.ts';
import { Redactor } from '@adl/shared';
import { sampleBundleFiles } from '../src/sample-bundle.ts';

const out = join(dirname(fileURLToPath(import.meta.url)), 'out');
const bundle = join(out, 'bundle');
const live = isLiveMode(process.env);

/** Made-up numbers for the metric stage. Not measurements. */
const INCIDENTS = [
  {
    id: 'INC-201',
    closed_at: '2026-01-12T10:00:00Z',
    postmortem_published_at: '2026-01-14T10:00:00Z',
  },
  {
    id: 'INC-202',
    closed_at: '2026-01-30T16:00:00Z',
    postmortem_published_at: '2026-02-03T16:00:00Z',
  },
  { id: 'INC-203', closed_at: '2026-02-18T09:00:00Z', postmortem_published_at: null },
  {
    id: 'INC-204',
    closed_at: '2026-03-04T15:47:00Z',
    postmortem_published_at: '2026-03-04T17:47:00Z',
  },
  { id: 'INC-205', closed_at: null, postmortem_published_at: null },
];

function writeBundle(): void {
  mkdirSync(bundle, { recursive: true });
  for (const [name, content] of Object.entries(sampleBundleFiles())) {
    writeFileSync(join(bundle, name), content);
  }
}

/**
 * A reply recorded from a live model run on this same generated bundle (after redaction), so the
 * offline demo shows real model output. Re-record it if the sample bundle's events change.
 */
const recorded = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'recorded-reply.json'),
  'utf8',
);

const model: LlmClient | undefined = live ? undefined : new FakeLlm([recorded]);

const cli = (args: string[]): Promise<number> =>
  runCli(args, {
    env: process.env,
    out: (t) => console.log(t),
    err: (t) => console.error(t),
    ...(model ? { llm: model } : {}),
  });

function before(): void {
  header('BEFORE: the raw incident bundle (fictional data)');
  writeBundle();
  const redactor = new Redactor();
  const { events } = loadBundle(bundle);
  for (const event of events) redactor.redact(event.text);
  const report = redactor.report();
  console.log(`Files: ${Object.keys(sampleBundleFiles()).join(', ')}`);
  console.log(`Events in the bundle: ${events.length}`);
  console.log(`Sensitive values a model would see without redaction: ${report.total}`);
  for (const [type, c] of Object.entries(report.byType)) {
    console.log(`  ${type.padEnd(22)} ${c.occurrences}`);
  }
}

async function run(): Promise<void> {
  header(live ? 'RUN: draft with the live model' : 'RUN: draft (recorded model reply)');
  if (!existsSync(bundle)) writeBundle();
  const code = await cli(['draft', '--bundle', bundle, '--out', out]);
  if (code !== 0) process.exitCode = code;
}

async function after(): Promise<void> {
  if (!existsSync(join(out, 'postmortem.md'))) await run();
  header('AFTER: the draft postmortem');
  console.log(readFileSync(join(out, 'postmortem.md'), 'utf8'));
  header('AFTER: redaction-report.json (counts and types only)');
  console.log(readFileSync(join(out, 'redaction-report.json'), 'utf8'));
}

async function metric(): Promise<void> {
  header('METRIC: close to publish, and share with a postmortem (FIXTURE numbers)');
  mkdirSync(out, { recursive: true });
  const file = join(out, 'incidents.json');
  writeFileSync(file, `${JSON.stringify(INCIDENTS, null, 2)}\n`);
  await cli(['metrics', '--incidents', file]);
}

const stage = process.argv[2] ?? 'all';
if (stage === 'all' || stage === 'before') rmSync(out, { recursive: true, force: true });
process.exitCode = await runStages({ before, run, after, metric }, stage);
