#!/usr/bin/env node
// Bumps every place a release version lives, so a release is one command plus a PR.
//   node scripts/release-prep.mjs 0.7.0 [--date 2026-12-06] [--dry-run]
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL, URL } from 'node:url';
import { parseArgs } from 'node:util';

const root = new URL('..', import.meta.url);

// Each row: file, then a function from a version to the exact text carrying it in that file.
const defaultRef = (v) => `DEFAULT_REF = 'v${v}'`;
// Every Azure Pipelines template carries the release as its rollcageRef default.
export const AZURE_TEMPLATES = [
  'steps/setup',
  'steps/agent-policy',
  'steps/secrets-guard',
  'steps/sbom-vuln-triage',
  'steps/policy-gates',
  'steps/pr-risk-gate',
  'steps/provenance',
  'jobs/gates',
];
const pins = [
  ['init/package.json', (v) => `"version": "${v}"`],
  ['create/package.json', (v) => `"version": "${v}"`],
  ['create/package.json', (v) => `"rollcage-init": "${v}"`],
  ['init/rollcage-init.mjs', defaultRef],
  ['pieces/12-golden-path-template/src/scaffold.ts', defaultRef],
  ['action.yml', (v) => `@v${v}`],
  ['SETUP.md', (v) => `v${v}`],
  ['docs/github-actions.md', (v) => `# v${v}`],
  ['docs/azure-devops.md', (v) => `v${v}`],
  ...AZURE_TEMPLATES.map((t) => [`azure/${t}.yml`, (v) => `default: v${v}`]),
];
export const targets = [...new Set(pins.map(([path]) => path)), 'CHANGELOG.md'];

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function prepare({ files, next, date }) {
  const prev = JSON.parse(files['init/package.json']).version;
  if (!/^\d+\.\d+\.\d+$/.test(next)) throw new Error(`Not a version: ${next}`);
  if (next === prev) throw new Error(`Already at ${prev}`);
  const out = { ...files };
  for (const [path, text] of pins) {
    // The lookahead keeps 0.6.1 from matching inside 0.6.10.
    const pattern = new RegExp(`${escape(text(prev))}(?![\\d.]*\\d)`, 'g');
    if (!pattern.test(out[path])) throw new Error(`${path}: expected to find ${text(prev)}`);
    out[path] = out[path].replace(pattern, text(next));
  }
  if (!out['CHANGELOG.md'].includes('## Unreleased'))
    throw new Error('CHANGELOG.md has no Unreleased section');
  out['CHANGELOG.md'] = out['CHANGELOG.md'].replace(
    '## Unreleased',
    `## Unreleased\n\n## ${next} (${date})`,
  );
  return { prev, files: out };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { date: { type: 'string' }, 'dry-run': { type: 'boolean' } },
  });
  const [next] = positionals;
  if (!next) {
    console.error('usage: node scripts/release-prep.mjs <version> [--date YYYY-MM-DD] [--dry-run]');
    process.exit(2);
  }
  const dry = values['dry-run'];
  const files = Object.fromEntries(targets.map((t) => [t, readFileSync(new URL(t, root), 'utf8')]));
  const result = prepare({
    files,
    next,
    date: values.date ?? new Date().toISOString().slice(0, 10),
  });
  for (const t of targets) {
    if (result.files[t] === files[t]) continue;
    console.log(`${dry ? 'would update' : 'updated'} ${t}`);
    if (!dry) writeFileSync(new URL(t, root), result.files[t]);
  }
  console.log(
    `${result.prev} -> ${next}. Review the CHANGELOG, open the release PR, then tag after merge.`,
  );
}
