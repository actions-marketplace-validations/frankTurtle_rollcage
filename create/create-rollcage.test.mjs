// create-rollcage is a thin alias: it must forward to the rollcage-init of the same version.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { URL } from 'node:url';

const json = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const create = json('./package.json');
const init = json('../init/package.json');

test('create-rollcage pins the rollcage-init of its own version, exactly', () => {
  assert.equal(create.version, init.version);
  assert.equal(create.dependencies['rollcage-init'], init.version);
  assert.deepEqual(Object.keys(create.dependencies), ['rollcage-init']);
});

test('the bin forwards every argument to rollcage-init', () => {
  const text = readFileSync(new URL('./create-rollcage.mjs', import.meta.url), 'utf8');
  assert.match(text, /from 'rollcage-init\/rollcage-init\.mjs'/);
  assert.match(text, /run\(process\.argv\.slice\(2\)\)/);
  assert.ok(init.files.includes('rollcage-init.mjs'));
});
