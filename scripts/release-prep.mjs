#!/usr/bin/env node
// Bumps every place a release version lives, so a release is one command plus a PR.
//   node scripts/release-prep.mjs 0.7.0 [--date 2026-12-06] [--dry-run]
import { readFileSync, writeFileSync } from 'node:fs';
import { URL } from 'node:url';

const root = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

export function prepare({ files, next, date }) {
  const prev = JSON.parse(files['init/package.json']).version;
  if (!/^\d+\.\d+\.\d+$/.test(next)) throw new Error(`Not a version: ${next}`);
  if (next === prev) throw new Error(`Already at ${prev}`);
  const out = { ...files };
  const swap = (path, from, to) => {
    if (!out[path].includes(from)) throw new Error(`${path}: expected to find ${from}`);
    out[path] = out[path].replaceAll(from, to);
  };
  swap('init/package.json', `"version": "${prev}"`, `"version": "${next}"`);
  swap('init/rollcage-init.mjs', `DEFAULT_REF = 'v${prev}'`, `DEFAULT_REF = 'v${next}'`);
  swap(
    'pieces/12-golden-path-template/src/scaffold.ts',
    `DEFAULT_REF = 'v${prev}'`,
    `DEFAULT_REF = 'v${next}'`,
  );
  swap('action.yml', `@v${prev}`, `@v${next}`);
  swap('SETUP.md', `v${prev}`, `v${next}`);
  swap('docs/github-actions.md', `# v${prev}`, `# v${next}`);
  if (!out['CHANGELOG.md'].includes('## Unreleased'))
    throw new Error('CHANGELOG.md has no Unreleased section');
  out['CHANGELOG.md'] = out['CHANGELOG.md'].replace(
    '## Unreleased',
    `## Unreleased\n\n## ${next} (${date})`,
  );
  return { prev, files: out };
}

const targets = [
  'init/package.json',
  'init/rollcage-init.mjs',
  'pieces/12-golden-path-template/src/scaffold.ts',
  'action.yml',
  'SETUP.md',
  'docs/github-actions.md',
  'CHANGELOG.md',
];

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const next = args.find((a) => /^\d/.test(a));
  const di = args.indexOf('--date');
  const date = di >= 0 ? args[di + 1] : new Date().toISOString().slice(0, 10);
  if (!next) {
    console.error('usage: node scripts/release-prep.mjs <version> [--date YYYY-MM-DD] [--dry-run]');
    process.exit(2);
  }
  const files = Object.fromEntries(targets.map((t) => [t, read(t)]));
  const result = prepare({ files, next, date });
  for (const t of targets) {
    if (result.files[t] === files[t]) continue;
    console.log(`${args.includes('--dry-run') ? 'would update' : 'updated'} ${t}`);
    if (!args.includes('--dry-run')) writeFileSync(new URL(t, root), result.files[t]);
  }
  console.log(
    `${result.prev} -> ${next}. Review the CHANGELOG, open the release PR, then tag after merge.`,
  );
}
