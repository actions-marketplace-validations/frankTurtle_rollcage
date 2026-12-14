import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { URL } from 'node:url';
import { BUILD_TYPE, statement } from '../azure/scripts/provenance-statement.mjs';
import { AZURE_TEMPLATES } from './release-prep.mjs';

const root = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const version = JSON.parse(read('init/package.json')).version;

test('every Azure step template defaults to the current release', () => {
  for (const t of AZURE_TEMPLATES) {
    const body = read(`azure/${t}.yml`);
    assert.match(
      body,
      new RegExp(
        `- name: rollcageRef[^\\n]*\\n\\s+type: string\\n\\s+default: v${version.replaceAll('.', '\\.')}\\n`,
      ),
      t,
    );
  }
});

test('piece templates pass the Rollcage ref and checkout through to setup', () => {
  for (const t of AZURE_TEMPLATES.filter((x) => x.startsWith('steps/') && x !== 'steps/setup')) {
    const body = read(`azure/${t}.yml`);
    assert.match(body, /- template: setup\.yml/, t);
    assert.match(body, /rollcageDir: \$\{\{ parameters\.rollcageDir \}\}/, t);
    assert.match(body, /rollcageRef: \$\{\{ parameters\.rollcageRef \}\}/, t);
  }
});

test('templates map secrets explicitly and never echo them', () => {
  const pr = read('azure/steps/pr-risk-gate.yml');
  assert.match(pr, /SYSTEM_ACCESSTOKEN: \$\(System\.AccessToken\)/);
  const sign = read('azure/steps/provenance.yml');
  assert.match(sign, /COSIGN_PRIVATE_KEY: \$\(COSIGN_PRIVATE_KEY\)/);
  assert.match(sign, /--key env:\/\/COSIGN_PRIVATE_KEY/);
  assert.doesNotMatch(sign, /echo[^\n]*\$COSIGN_PRIVATE_KEY/);
});

test('install-tool.sh pins a digest for every tool on every supported platform', () => {
  const script = read('azure/scripts/install-tool.sh');
  const digests = [...script.matchAll(/^\s+(\S+)\) echo ([0-9a-f]{64}) ;;$/gm)].map((m) => m[1]);
  for (const tool of ['gitleaks', 'syft', 'grype', 'conftest', 'cosign', 'bicep']) {
    const count = digests.filter((a) => a.toLowerCase().startsWith(tool)).length;
    assert.equal(count, 4, `${tool}: linux and darwin on amd64 and arm64`);
  }
});

test('install-tool.sh rejects an unknown tool before downloading anything', () => {
  assert.throws(
    () =>
      execFileSync(
        'bash',
        [new URL('azure/scripts/install-tool.sh', root).pathname, 'nope', tmpdir()],
        { stdio: 'pipe' },
      ),
    /unknown tool/,
  );
});

const env = {
  SYSTEM_COLLECTIONURI: 'https://dev.azure.com/org/',
  SYSTEM_TEAMPROJECT: 'My Project',
  SYSTEM_DEFINITIONID: '4',
  SYSTEM_DEFINITIONNAME: 'ci',
  BUILD_BUILDID: '77',
  BUILD_REASON: 'IndividualCI',
  BUILD_REPOSITORY_URI: 'https://github.com/o/r',
  BUILD_SOURCEBRANCH: 'refs/heads/main',
  BUILD_SOURCEVERSION: 'abc123',
};

test('provenance statement names the build, the commit and each file digest', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prov-'));
  const file = join(dir, 'app.tgz');
  writeFileSync(file, 'hello');
  const s = statement([file], env);
  assert.equal(s._type, 'https://in-toto.io/Statement/v1');
  assert.deepEqual(s.subject, [
    {
      name: 'app.tgz',
      digest: { sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824' },
    },
  ]);
  assert.equal(s.predicate.buildDefinition.buildType, BUILD_TYPE);
  assert.deepEqual(s.predicate.buildDefinition.resolvedDependencies[0].digest, {
    gitCommit: 'abc123',
  });
  assert.equal(
    s.predicate.runDetails.builder.id,
    'https://dev.azure.com/org/My%20Project/_build?definitionId=4',
  );
  assert.equal(
    s.predicate.runDetails.metadata.invocationId,
    'https://dev.azure.com/org/My%20Project/_build/results?buildId=77',
  );
});

test('provenance statement refuses to run outside a pipeline or without files', () => {
  assert.throws(() => statement([], env), /usage/);
  assert.throws(() => statement(['x'], {}), /SYSTEM_COLLECTIONURI is not set/);
});
