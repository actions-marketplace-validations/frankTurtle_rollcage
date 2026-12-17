import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PIECES,
  parseAgents,
  parseAzureRemote,
  parsePieces,
  parseRemote,
  run,
} from './rollcage-init.mjs';

const SOURCE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHA_PIN = /@[0-9a-f]{40} # \S+/;

function repo(files = {}, remote = 'https://github.com/acme/widgets.git') {
  const dir = mkdtempSync(join(tmpdir(), 'rollcage-init-test-'));
  execFileSync('git', ['init', '--quiet'], { cwd: dir });
  if (remote) execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: dir });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

function init(dir, ...args) {
  const out = [];
  const err = [];
  const code = run(['--dir', dir, '--source', SOURCE, '--no-build', ...args], {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

const read = (dir, path) => readFileSync(join(dir, path), 'utf8');

test('parsePieces: defaults, only, without, and bad input', () => {
  assert.deepEqual(parsePieces(), DEFAULT_PIECES);
  assert.deepEqual(parsePieces('1,4'), ['01', '04']);
  assert.deepEqual(parsePieces(undefined, '3,10'), ['01', '02', '04', '05', '06']);
  assert.throws(() => parsePieces('07'), /not-yet-supported piece 07/);
});

test('parseRemote handles https and ssh remotes', () => {
  assert.deepEqual(parseRemote('git@github.com:acme/widgets.git'), {
    owner: 'acme',
    repo: 'widgets',
  });
  assert.deepEqual(parseRemote('https://github.com/acme/widgets'), {
    owner: 'acme',
    repo: 'widgets',
  });
  assert.equal(parseRemote('https://gitlab.com/acme/widgets'), null);
});

test('empty repo: writes every default piece, pinned by SHA, nothing unfilled', () => {
  const dir = repo();
  const { code, out } = init(dir);
  assert.equal(code, 0, out);
  for (const path of [
    '.github/workflows/rollcage.yml',
    '.github/workflows/gate-pr-risk.yml',
    '.github/workflows/agent-policy.yml',
    '.github/workflows/secrets-scan.yml',
    '.github/workflows/sbom-vuln.yml',
    '.github/workflows/policy-gates.yml',
    '.github/workflows/dora-weekly.yml',
    '.github/workflows/provenance.yml',
    '.claude/settings.json',
    '.claude/agent-policy.yml',
    'policy/AI_CODING_AGENT_POLICY.md',
    'risk-gate.yml',
    '.rollcage.json',
  ]) {
    assert.ok(existsSync(join(dir, path)), `${path} should exist`);
  }
  for (const file of ['gate-pr-risk', 'sbom-vuln', 'policy-gates', 'dora-weekly', 'provenance']) {
    assert.match(read(dir, `.github/workflows/${file}.yml`), SHA_PIN, file);
  }
  assert.match(read(dir, '.github/workflows/agent-policy.yml'), SHA_PIN);
  assert.match(read(dir, '.github/CODEOWNERS'), /@acme/);
  assert.match(read(dir, '.github/workflows/provenance.yml'), /acme\/widgets\/\.github/);
  assert.equal(read(dir, 'risk-gate.yml').includes('mode: observe'), true);
  const workflows = readdirSync(join(dir, '.github/workflows'))
    .map((f) => read(dir, `.github/workflows/${f}`))
    .join('\n');
  assert.equal(workflows.includes('__'), false, 'no template tokens left');
  const policy = read(dir, 'policy/AI_CODING_AGENT_POLICY.md');
  assert.equal(/<[A-Z][A-Z /_]*>/.test(policy), false, 'policy placeholders filled');
});

test('non-pnpm repo gets no pnpm/action-setup step; a pnpm repo keeps it', () => {
  const plain = repo({ 'package.json': '{"name":"x"}' });
  init(plain);
  assert.equal(
    read(plain, '.github/workflows/gate-pr-risk.yml').includes('pnpm/action-setup'),
    false,
  );
  assert.equal(
    read(plain, '.github/workflows/dora-weekly.yml').includes('pnpm/action-setup'),
    false,
  );

  const pnpm = repo({ 'package.json': '{"name":"x","packageManager":"pnpm@10.30.3"}' });
  init(pnpm);
  assert.match(read(pnpm, '.github/workflows/gate-pr-risk.yml'), /pnpm\/action-setup@/);
  assert.match(read(pnpm, '.github/workflows/dora-weekly.yml'), /pnpm\/action-setup@/);
});

test('never overwrites, and does not duplicate jobs an existing ci.yml already calls', () => {
  const dir = repo({
    'risk-gate.yml': 'mode: enforce\n',
    '.github/workflows/ci.yml': `jobs:
  risk-gate:
    uses: ./.github/workflows/gate-pr-risk.yml
  secrets:
    uses: ./.github/workflows/secrets-scan.yml
`,
  });
  const { code, out } = init(dir);
  assert.equal(code, 0, out);
  assert.equal(read(dir, 'risk-gate.yml'), 'mode: enforce\n');
  assert.match(out, /skipped\s+risk-gate\.yml/);
  const caller = read(dir, '.github/workflows/rollcage.yml');
  assert.equal(caller.includes('gate-pr-risk.yml'), false);
  assert.equal(caller.includes('secrets-scan.yml'), false);
  assert.match(caller, /sbom-vuln\.yml/);
});

test('second run is a no-op that writes nothing new', () => {
  const dir = repo();
  init(dir);
  const again = init(dir);
  assert.equal(again.code, 0);
  assert.equal(/\bwritten\b/.test(again.out), false);
});

test('--pieces and --without limit what is written; --dry-run writes nothing', () => {
  const only = repo();
  init(only, '--pieces', '04');
  assert.ok(existsSync(join(only, '.github/workflows/secrets-scan.yml')));
  assert.equal(existsSync(join(only, '.github/workflows/gate-pr-risk.yml')), false);
  assert.equal(existsSync(join(only, '.claude')), false);

  const dry = repo();
  const { out } = init(dry, '--dry-run');
  assert.match(out, /would-write\s+\.github\/workflows\/rollcage\.yml/);
  assert.equal(existsSync(join(dry, '.github')), false);
});

test('refuses a non-repo and a missing owner, and reports usage errors', () => {
  const notRepo = mkdtempSync(join(tmpdir(), 'rollcage-init-test-'));
  assert.equal(init(notRepo).code, 1);
  assert.match(init(repo({}, null)).err, /pass --owner/);
  assert.equal(run(['--nope'], { out() {}, err() {} }), 2);
  assert.equal(run(['--help'], { out() {}, err() {} }), 0);
});

test('piece 02 hook is reported as a manual step when not built', () => {
  const dir = repo();
  const { out } = init(dir);
  assert.match(out, /manual\s+\.claude\/hooks\/agent-policy-hook\.mjs/);
  assert.match(out, /Build the agent hook/);
});

test('parseAgents: default, order, case and bad names', () => {
  assert.deepEqual(parseAgents(), ['claude']);
  assert.deepEqual(parseAgents('gemini, Codex,claude,codex'), ['claude', 'codex', 'gemini']);
  assert.throws(() => parseAgents('cursor'), /unknown agent cursor/);
  assert.throws(() => parseAgents(','), /unknown agent/);
});

test("--agent codex,qwen,gemini writes each agent's hook settings into the neutral home", () => {
  const dir = repo();
  const { code, out } = init(dir, '--pieces', '02', '--agent', 'codex,qwen,gemini');
  assert.equal(code, 0);
  assert.match(out, /Agents: codex, qwen, gemini/);
  assert.equal(existsSync(join(dir, '.claude')), false);
  const codex = JSON.parse(read(dir, '.codex/hooks.json'));
  const pre = codex.hooks.PreToolUse[0];
  assert.equal(pre.matcher, '*');
  assert.match(
    pre.hooks[0].command,
    /\.rollcage\/hooks\/agent-policy-hook\.mjs" hook pre --agent codex$/,
  );
  assert.match(
    JSON.parse(read(dir, '.qwen/settings.json')).hooks.PreToolUse[0].hooks[0].command,
    /\$QWEN_PROJECT_DIR\/\.rollcage\/hooks\/.*--agent qwen/,
  );
  const gemini = JSON.parse(read(dir, '.gemini/settings.json'));
  assert.equal(gemini.hooksConfig.enabled, true);
  assert.match(gemini.hooks.BeforeTool[0].hooks[0].command, /--agent gemini/);
  const config = read(dir, '.rollcage/agent-policy.yml');
  for (const p of ['.codex/hooks.json', '.qwen/settings.json', '.gemini/settings.json']) {
    assert.match(config, new RegExp(`- ${p.replaceAll('.', '\\.')}\n`));
  }
  assert.match(config, /- \.rollcage\/agent-policy\.yml/);
  assert.doesNotMatch(config, /\.claude\//);
  assert.match(out, /manual\s+\.rollcage\/hooks\/agent-policy-hook\.mjs/);
  assert.match(out, /Codex: hooks .*`\/hooks`/);
  assert.match(out, /Qwen Code: start `qwen` once/);
  assert.match(out, /Gemini CLI: trust this folder/);
  assert.match(read(dir, 'policy/AI_CODING_AGENT_POLICY.md'), /\.rollcage\/agent-policy\.yml/);
  assert.deepEqual(JSON.parse(read(dir, '.rollcage.json')).agents, ['codex', 'qwen', 'gemini']);
});

test('--agent claude,codex keeps the hook in .claude and points Codex at it', () => {
  const dir = repo();
  init(dir, '--pieces', '02', '--agent', 'claude,codex');
  assert.ok(existsSync(join(dir, '.claude/settings.json')));
  assert.ok(existsSync(join(dir, '.claude/agent-policy.yml')));
  assert.equal(existsSync(join(dir, '.rollcage')), false);
  assert.match(read(dir, '.codex/hooks.json'), /\/\.claude\/hooks\/agent-policy-hook\.mjs/);
  assert.match(init(repo(), '--agent', 'cursor').err, /unknown agent cursor/);
});

test('embedded action pins match piece 12 template, and a dash-leading ref is rejected', () => {
  const template = readFileSync(
    join(SOURCE, 'pieces/12-golden-path-template/template/.github/workflows/build-test.yml'),
    'utf8',
  );
  const dir = repo();
  init(dir);
  const generated = read(dir, '.github/workflows/agent-policy.yml');
  const pin = /actions\/checkout@[0-9a-f]{40} # \S+/;
  assert.equal(generated.match(pin)?.[0], template.match(pin)?.[0]);
  assert.match(init(repo(), '--ref=--upload-pack=x').err, /invalid --ref/);
});

test('--factory adds piece 15 and the pieces it needs, pinned, with next steps', () => {
  assert.deepEqual(parsePieces('03', undefined, true), ['01', '02', '03', '04', '05', '06', '15']);
  assert.throws(() => parsePieces('15'), /added with --factory/);
  assert.throws(() => parsePieces(undefined, '04', true), /--factory needs piece 04/);
  assert.ok(!DEFAULT_PIECES.includes('15'));

  const dir = repo({ 'package.json': '{"packageManager":"pnpm@10.30.3"}' });
  const { code, out } = init(dir, '--factory');
  assert.equal(code, 0, out);
  for (const path of [
    '.github/workflows/software-factory.yml',
    '.github/workflows/software-factory-verify.yml',
    'factory.yaml',
    '.github/workflows/secrets-scan.yml',
    '.github/workflows/policy-gates.yml',
  ]) {
    assert.ok(existsSync(join(dir, path)), `${path} written`);
  }
  for (const wf of ['software-factory.yml', 'software-factory-verify.yml']) {
    const text = read(dir, `.github/workflows/${wf}`);
    assert.doesNotMatch(text, /__ROLLCAGE_REF__/);
    assert.match(text, /rollcage\/pieces\/15-software-factory@[0-9a-f]{40} # \S+/);
  }
  assert.match(read(dir, '.github/workflows/software-factory-verify.yml'), /pnpm\/action-setup/);
  assert.match(read(dir, 'factory.yaml'), /run: \[pnpm, test\]/);
  assert.match(read(dir, 'docs/branch-protection.md'), /software-factory\/verify/);
  assert.match(out, /gh secret set ANTHROPIC_API_KEY/);
  assert.match(out, /FACTORY_ENABLED/);
  assert.match(out, /15 Software factory/);
});

test('--factory on a non-pnpm repo drops the pnpm steps; existing files stay; dry run writes nothing', () => {
  const plain = repo({ 'go.mod': 'module x\n', 'factory.yaml': 'mine\n' });
  const { out } = init(plain, '--factory');
  const verify = read(plain, '.github/workflows/software-factory-verify.yml');
  assert.doesNotMatch(verify, /pnpm/);
  assert.match(verify, /TODO: install your dependencies/);
  assert.equal(read(plain, 'factory.yaml'), 'mine\n');
  assert.match(out, /skipped +factory.yaml \(already exists\)/);
  assert.doesNotMatch(out, /gh secret set/); // factory.yaml was not written by this run

  const npm = repo({ 'package.json': '{}' });
  init(npm, '--factory');
  assert.match(read(npm, 'factory.yaml'), /run: \[npm, test\]/);

  const other = repo({ 'Cargo.toml': '' });
  init(other, '--factory');
  assert.match(read(other, 'factory.yaml'), /checks: \[\] # SET THIS/);

  const dry = repo();
  const dryRun = init(dry, '--factory', '--dry-run');
  assert.match(dryRun.out, /would-write +\.github\/workflows\/software-factory\.yml/);
  assert.deepEqual(readdirSync(dry), ['.git']);
});

test('parseAzureRemote handles Azure Repos https and ssh remotes', () => {
  assert.deepEqual(parseAzureRemote('https://acme@dev.azure.com/acme/Shop/_git/widgets'), {
    owner: 'acme',
    repo: 'widgets',
  });
  assert.deepEqual(parseAzureRemote('git@ssh.dev.azure.com:v3/acme/Shop/widgets'), {
    owner: 'acme',
    repo: 'widgets',
  });
  assert.equal(parseAzureRemote('https://github.com/acme/widgets'), null);
  assert.equal(parseAzureRemote('https://dev.azure.com/acme/Shop'), null);
  const start = Date.now();
  assert.equal(parseAzureRemote(`dev.azure.com/${'dev.azure.com:!'.repeat(20000)}`), null);
  assert.ok(Date.now() - start < 200, 'parses crafted remotes in linear time');
});

test('--ci azure-devops writes azure-pipelines.yml and the neutral files, no GitHub workflows', () => {
  const dir = repo({}, 'https://acme@dev.azure.com/acme/Shop/_git/widgets');
  const { code, out } = init(dir, '--ci', 'azure-devops', '--ref', 'v0.9.1');
  assert.equal(code, 0, out);
  assert.match(out, /on Azure DevOps/);
  assert.match(out, /Service connections/);
  for (const path of [
    'azure-pipelines.yml',
    '.claude/settings.json',
    '.claude/agent-policy.yml',
    'policy/AI_CODING_AGENT_POLICY.md',
    'risk-gate.yml',
    '.pre-commit-config.yaml',
    'SECURITY.md',
  ]) {
    assert.ok(existsSync(join(dir, path)), `${path} should exist`);
  }
  assert.equal(existsSync(join(dir, '.github')), false, 'no GitHub files');
  const pipeline = read(dir, 'azure-pipelines.yml');
  assert.match(pipeline, /template: azure\/jobs\/gates\.yml@rollcage/);
  assert.match(pipeline, /ref: refs\/tags\/v0\.9\.1 # [0-9a-f]{40}/);
  assert.match(pipeline, /rollcageRef: v0\.9\.1/);
  assert.doesNotMatch(pipeline, /: false/);
  assert.match(read(dir, '.claude/agent-policy.yml'), /- azure-pipelines\.yml/);
  assert.match(read(dir, 'policy/AI_CODING_AGENT_POLICY.md'), /acme/);
  assert.equal(JSON.parse(read(dir, '.rollcage.json')).ci, 'azure-devops');
});

test('--ci azure-devops turns off pieces left out, and refuses GitHub-only pieces', () => {
  const dir = repo({}, null);
  const { code, out } = init(dir, '--ci', 'azure-devops', '--without', '1,5', '--ref', 'main');
  assert.equal(code, 0, out);
  const pipeline = read(dir, 'azure-pipelines.yml');
  assert.match(pipeline, /ref: refs\/heads\/main/);
  assert.match(pipeline, /riskGate: false/);
  assert.match(pipeline, /sbom: false/);
  assert.equal(existsSync(join(dir, 'risk-gate.yml')), false);
  assert.throws(() => parsePieces('3', undefined, false, 'azure-devops'), /GitHub only/);
  assert.throws(() => parsePieces(undefined, undefined, true, 'azure-devops'), /--factory/);
  assert.equal(init(repo(), '--ci', 'gitlab').code, 1);
});
