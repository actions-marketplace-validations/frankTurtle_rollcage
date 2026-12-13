import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AZURE_TEMPLATES, prepare } from './release-prep.mjs';

const files = () => ({
  'init/package.json': '{ "version": "0.6.1" }',
  'create/package.json': '{ "version": "0.6.1", "dependencies": { "rollcage-init": "0.6.1" } }',
  'init/rollcage-init.mjs': "const DEFAULT_REF = 'v0.6.1';",
  'pieces/12-golden-path-template/src/scaffold.ts': "export const DEFAULT_REF = 'v0.6.1';",
  'action.yml': 'uses: a/b@v0.6.1\nuses: a/c@v0.6.1',
  'SETUP.md': '--ref v0.6.1',
  'docs/github-actions.md': '@<sha> # v0.6.1',
  'docs/azure-devops.md': 'ref: refs/tags/v0.6.1\nrollcageRef: v0.6.1',
  'CHANGELOG.md': '# Changelog\n\n## Unreleased\n\n- x\n',
  ...Object.fromEntries(AZURE_TEMPLATES.map((t) => [`azure/${t}.yml`, '    default: v0.6.1\n'])),
});

test('bumps every file and cuts the changelog', () => {
  const { prev, files: out } = prepare({ files: files(), next: '0.7.0', date: '2026-12-06' });
  assert.equal(prev, '0.6.1');
  for (const body of Object.values(out)) assert.doesNotMatch(body, /0\.6\.1/);
  assert.match(out['CHANGELOG.md'], /## Unreleased\n\n## 0\.7\.0 \(2026-12-06\)\n\n- x/);
});

test('rejects a bad or repeated version', () => {
  assert.throws(() => prepare({ files: files(), next: 'v1', date: 'd' }));
  assert.throws(() => prepare({ files: files(), next: '0.6.1', date: 'd' }));
});

test('leaves longer versions that merely start with the old one alone', () => {
  const f = files();
  f['SETUP.md'] = '--ref v0.6.1 and v0.6.10';
  const { files: out } = prepare({ files: f, next: '0.7.0', date: 'd' });
  assert.equal(out['SETUP.md'], '--ref v0.7.0 and v0.6.10');
});
