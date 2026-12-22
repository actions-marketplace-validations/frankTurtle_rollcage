import { execFile } from 'node:child_process';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createLlm, type CommandResult } from '@adl/shared';
import { parseLedger, scriptedProvider, type ModelProvider, type ScriptedTurn } from 'escapement';
import { jsonSchema, loadConfig, type FactoryConfig } from './config.js';
import { guardedFetch } from './egress.js';
import { describeOutcome, type Evidence } from '@adl/fix-verifier/src/evidence.ts';
import { gatherEvidence, gitleaksTreeScan, type TreeScan } from './evidence.js';
import { recordDigest, refused, resumeFactory, runFactory, type FactoryRecord } from './factory.js';
import { decideIntake, type LabelEvent } from './intake.js';
import { modelProvider } from './provider.js';
import { buildPredicate, checkReceipt } from './receipt.js';
import { loadModelKey, recordLeaks } from './secrets.js';
import { renderSummary } from './summary.js';
import type { CheckRunner } from './tools.js';
import {
  changedPathsOf,
  checkFix,
  decideVerification,
  scoreRisk,
  type StepResult,
  type Verification,
} from './verify.js';
import { Workspace } from './workspace.js';

export interface CliIo {
  out: (text: string) => void;
  err: (text: string) => void;
  env: Record<string, string | undefined>;
  /** Builds the model. Tests inject a scripted one. */
  provider?: (config: FactoryConfig) => ModelProvider;
  /** Runs one configured check. Tests inject a fake. */
  runCheck?: (root: string) => CheckRunner;
  /** The strict secrets scan of one commit's tree. Tests inject a fake. */
  scan?: (root: string, baseSha: string) => TreeScan;
}

const USAGE = `software-factory <command> [options]

  schema                                          print the JSON Schema for factory.yaml
  validate  --config F                            check factory.yaml
  intake    --config F --event F --permission P   decide whether a label event starts or resumes a run
  run       --config F --event F --root D --base-sha S --out F [--model live|script --script F]
  resume    --config F --record F --digest D --decision approve|decline --by LOGIN --root D --out F [--model ...]
  digest    --record F                            print the record digest a resume must match
  apply     --record F --root D                   write a completed run's changes into a checkout
  checks    --config F --root D                   run the configured checks (no shell, no secrets)
  evidence  --config F --root D --base-sha S --out F   gather fix evidence: secrets before and after,
                                                  and the change's tests run on the old code
  verify    --config F --results F --diff F [--risk-config F] [--evidence F] --out F
  receipt   --record F --verification F [--sbom F] --predicate F
  check-receipt --statement F --patch F --record F [--sbom F]
  summary   --record F [--verification F]
  sandbox-check --root D [--config F] [--hosts H,H]  prove a check cannot see the model key (use a canary),
                                                    cannot sudo and cannot reach the hosts

Exit codes: 0 ok, 1 refused or failed, 2 usage error.`;

const OPTIONS = {
  config: { type: 'string' },
  event: { type: 'string' },
  permission: { type: 'string' },
  root: { type: 'string' },
  'base-sha': { type: 'string' },
  out: { type: 'string' },
  model: { type: 'string' },
  script: { type: 'string' },
  record: { type: 'string' },
  digest: { type: 'string' },
  decision: { type: 'string' },
  by: { type: 'string' },
  results: { type: 'string' },
  diff: { type: 'string' },
  'risk-config': { type: 'string' },
  verification: { type: 'string' },
  evidence: { type: 'string' },
  sbom: { type: 'string' },
  patch: { type: 'string' },
  predicate: { type: 'string' },
  statement: { type: 'string' },
  hosts: { type: 'string' },
} as const;

class UsageError extends Error {}

/** Keep in step with src/sandbox-probe.mjs. */
const PROBE_ITERATIONS = 1000;

/** What src/sandbox-probe.mjs prints. */
interface ProbeResult {
  uid: number;
  environRead: number;
  environDenied: number;
  keyIn: string[];
  keyFileReadable: boolean;
  sudo: boolean;
  reachable: string[];
}

const read = (path: string) => readFileSync(path, 'utf8');
const readJson = <T>(path: string): T => JSON.parse(read(path)) as T;
const readOptional = (path: string | undefined) => {
  if (!path) return undefined;
  try {
    return read(path);
  } catch {
    return undefined;
  }
};
/** The evidence file, or undefined when it is missing or unreadable: verification then says so. */
const readEvidence = (path: string | undefined): Evidence | undefined => {
  try {
    const e = JSON.parse(readOptional(path) ?? '') as Evidence;
    return e?.findings?.outcome && e.regression?.outcome ? e : undefined;
  } catch {
    return undefined;
  }
};
const writeJson = (path: string, value: unknown) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};

/** Map a GitHub `issues` event payload to the fields the factory reads. */
export function parseEvent(payload: Record<string, unknown>): LabelEvent {
  const p = payload as {
    action?: string;
    label?: { name?: string };
    sender?: { login?: string; type?: string };
    issue?: { number?: number; title?: string; body?: string | null; pull_request?: unknown };
  };
  if (!p.issue || typeof p.issue.number !== 'number')
    throw new UsageError('the event has no issue');
  return {
    action: p.action ?? '',
    label: p.label?.name ?? '',
    sender: p.sender?.login ?? '',
    senderType: p.sender?.type ?? '',
    issue: {
      number: p.issue.number,
      title: p.issue.title ?? '',
      body: p.issue.body ?? '',
      isPullRequest: p.issue.pull_request !== undefined,
    },
  };
}

const CHECK_USER = /^[a-z_][a-z0-9_-]{0,31}$/;

/**
 * The program, arguments and environment for one check. No shell, and an environment with no
 * secrets in it. With `FACTORY_CHECK_USER` set (the workflow does), the check runs as that
 * unprivileged user through `sudo -n -u USER -- env -i ...`, with its own HOME and TMPDIR. A
 * process under another uid cannot read this process's memory or its parents' /proc/<pid>/environ,
 * and that user has no sudo of its own. Unset (local runs), the check runs as the current user.
 */
export function checkCommand(
  [cmd, ...args]: readonly string[],
  env: Record<string, string | undefined>,
): { file: string; args: string[]; env: Record<string, string> } {
  const user = env['FACTORY_CHECK_USER'];
  const safeEnv: Record<string, string> = { CI: 'true' };
  const keep = user ? ['PATH', 'LANG'] : ['PATH', 'HOME', 'LANG', 'TMPDIR', 'RUNNER_TEMP'];
  for (const key of keep) {
    const v = env[key];
    if (v) safeEnv[key] = v;
  }
  if (!user) return { file: cmd as string, args, env: safeEnv };
  if (!CHECK_USER.test(user)) throw new Error(`FACTORY_CHECK_USER is not a user name: ${user}`);
  const home = env['FACTORY_CHECK_HOME'] || `/home/${user}`;
  safeEnv['HOME'] = home;
  safeEnv['TMPDIR'] = `${home}/tmp`;
  const assignments = Object.entries(safeEnv).map(([k, v]) => `${k}=${v}`);
  return {
    file: 'sudo',
    args: ['-n', '-u', user, '--', 'env', '-i', ...assignments, cmd as string, ...args],
    env: { PATH: env['PATH'] ?? '/usr/bin:/bin' },
  };
}

/** The real check runner: the repository as cwd, and the command from `checkCommand`. */
export function processCheckRunner(
  root: string,
  env: Record<string, string | undefined>,
): CheckRunner {
  return (argv) =>
    new Promise<CommandResult>((resolve) => {
      let run: ReturnType<typeof checkCommand>;
      try {
        run = checkCommand(argv, env);
      } catch (e) {
        resolve({ code: null, stdout: '', stderr: '', error: (e as Error).message });
        return;
      }
      execFile(
        run.file,
        run.args,
        { cwd: root, env: run.env, timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => {
          const code = error ? (typeof error.code === 'number' ? error.code : null) : 0;
          resolve({
            code,
            stdout,
            stderr,
            ...(error && code === null ? { error: error.message } : {}),
          });
        },
      );
    });
}

export async function main(argv: string[], io: CliIo): Promise<number> {
  const [command, ...rest] = argv;
  let v: Partial<Record<keyof typeof OPTIONS, string>>;
  try {
    v = parseArgs({ args: rest, options: OPTIONS, strict: true }).values as typeof v;
  } catch (e) {
    io.err(`${(e as Error).message}\n${USAGE}`);
    return 2;
  }
  const need = (name: keyof typeof OPTIONS): string => {
    const value = v[name];
    if (!value) throw new UsageError(`${command} needs --${name}`);
    return value;
  };

  let modelKey: string | undefined;
  const provider = (config: FactoryConfig): ModelProvider => {
    const mode = v.model ?? 'live';
    if (mode === 'script') return scriptedProvider(readJson<ScriptedTurn[]>(need('script')));
    if (mode !== 'live' && mode !== 'claude')
      throw new UsageError('--model must be live or script');
    modelKey = loadModelKey(io.env, config.model.secret);
    if (io.provider) return io.provider(config);
    // Only the resolved model settings reach the client; the key comes from the private file.
    const env: Record<string, string | undefined> = {
      ROLLCAGE_LLM_PROVIDER: config.model.provider,
      ROLLCAGE_LLM_API_KEY: modelKey,
      ...(config.model.model ? { ROLLCAGE_LLM_MODEL: config.model.model } : {}),
      ...(config.model.baseUrl ? { ROLLCAGE_LLM_BASE_URL: config.model.baseUrl } : {}),
    };
    return modelProvider(
      createLlm(env, guardedFetch(config.sandbox.egressAllow)),
      config.model.provider === 'anthropic' ? 'claude' : 'openai',
    );
  };
  const checkRunner = (root: string) => io.runCheck?.(root) ?? processCheckRunner(root, io.env);
  const finish = (record: FactoryRecord) => {
    // The record becomes a downloadable artifact. Never store one that leaks the key or a credential.
    const leaks = recordLeaks(record, modelKey);
    if (leaks.length > 0) {
      const safe = refused(
        record.issue,
        record.baseSha,
        `the run record was not stored: ${leaks.join('; ')}`,
      );
      writeJson(need('out'), safe);
      io.out(`halted: ${safe.reason}`);
      return 1;
    }
    writeJson(need('out'), record);
    io.out(`${record.status}: ${record.reason.split('\n')[0]}`);
    if (record.status === 'suspended') io.out(`digest: ${recordDigest(record)}`);
    return 0;
  };

  try {
    switch (command) {
      case 'schema':
        io.out(JSON.stringify(jsonSchema(), null, 2));
        return 0;
      case 'validate': {
        const config = loadConfig(read(need('config')));
        io.out(
          `factory.yaml is valid: label ${config.intake.label}, ${config.checks.length} check(s), verify ${config.verify.pieces.join(', ')}`,
        );
        return 0;
      }
      case 'intake': {
        const config = loadConfig(read(need('config')));
        const decision = decideIntake(config, parseEvent(readJson(need('event'))), {
          enabled: io.env['FACTORY_ENABLED'],
          labelerPermission: need('permission'),
        });
        io.out(JSON.stringify(decision));
        return 0;
      }
      case 'run': {
        const event = parseEvent(readJson(need('event')));
        const baseSha = need('base-sha');
        let config: FactoryConfig;
        try {
          config = loadConfig(readOptional(v.config));
        } catch (e) {
          return finish(refused(event.issue.number, baseSha, (e as Error).message));
        }
        const root = need('root');
        return finish(
          await runFactory({
            config,
            issue: event.issue,
            workspace: Workspace.onDisk(root),
            provider: provider(config),
            runCheck: checkRunner(root),
            baseSha,
          }),
        );
      }
      case 'resume': {
        const config = loadConfig(read(need('config')));
        const decision = need('decision');
        if (decision !== 'approve' && decision !== 'decline')
          throw new UsageError('--decision must be approve or decline');
        const root = need('root');
        return finish(
          await resumeFactory({
            config,
            record: readJson<FactoryRecord>(need('record')),
            expectedDigest: need('digest'),
            decision: { approved: decision === 'approve', by: need('by') },
            workspace: Workspace.onDisk(root),
            provider: provider(config),
            runCheck: checkRunner(root),
          }),
        );
      }
      case 'apply': {
        const record = readJson<FactoryRecord>(need('record'));
        if (record.status !== 'completed')
          throw new UsageError(`the run is ${record.status}; only a completed run is applied`);
        Workspace.onDisk(need('root')).apply(record.changes);
        io.out(
          `applied ${Object.keys(record.changes).length} file(s) from run ${record.ledger?.runId ?? ''}`,
        );
        return 0;
      }
      case 'checks': {
        const config = loadConfig(read(need('config')));
        const runCheck = checkRunner(need('root'));
        let failed = false;
        for (const check of config.checks) {
          const r = await runCheck(check.run);
          io.out(`${r.code === 0 ? 'passed' : 'FAILED'}: ${check.name}`);
          if (r.code !== 0) {
            failed = true;
            io.out(`${r.stdout}${r.stderr}${r.error ?? ''}`.slice(-4_000));
          }
        }
        return failed ? 1 : 0;
      }
      case 'evidence': {
        const config = loadConfig(read(need('config')));
        const root = need('root');
        const baseSha = need('base-sha');
        const evidence = await gatherEvidence({
          root,
          baseSha,
          checks: config.checks,
          runCheck: checkRunner(root),
          scan: io.scan?.(root, baseSha) ?? gitleaksTreeScan(root, baseSha, io.env),
        });
        writeJson(need('out'), evidence);
        io.out(`secrets before and after: ${describeOutcome(evidence.findings)}`);
        io.out(`tests on the old code: ${describeOutcome(evidence.regression)}`);
        return 0;
      }
      case 'digest':
        io.out(recordDigest(readJson<FactoryRecord>(need('record'))));
        return 0;
      case 'verify': {
        const config = loadConfig(read(need('config')));
        const diff = read(need('diff'));
        const results = readJson<StepResult[]>(need('results'));
        const verification = decideVerification(config, {
          results,
          risk: scoreRisk(diff, readOptional(v['risk-config'])),
          changedPaths: changedPathsOf(diff),
          fix: checkFix(diff),
          evidence: readEvidence(v.evidence),
        });
        writeJson(need('out'), verification);
        io.out(
          `verification ${verification.passed ? 'passed' : 'failed'}; ${verification.route}: ${verification.routeReason}`,
        );
        for (const f of verification.failures) io.out(`  failed: ${f}`);
        return verification.passed ? 0 : 1;
      }
      case 'receipt': {
        const record = readJson<FactoryRecord>(need('record'));
        const predicate = buildPredicate(
          record,
          readJson<Verification>(need('verification')),
          readOptional(v.sbom) ?? null,
        );
        writeJson(need('predicate'), predicate);
        io.out(`receipt predicate written for ledger ${predicate.ledger.digest.slice(0, 12)}`);
        return 0;
      }
      case 'check-receipt': {
        const record = readJson<FactoryRecord>(need('record'));
        if (!record.ledger) throw new UsageError('the record has no ledger');
        const check = checkReceipt(readJson(need('statement')), {
          patch: read(need('patch')),
          ledger: parseLedger(JSON.stringify(record.ledger)),
          sbomText: readOptional(v.sbom) ?? null,
        });
        io.out(
          check.ok
            ? 'receipt matches the patch, the ledger replays, verification passed'
            : check.problems.join('\n'),
        );
        return check.ok ? 0 : 1;
      }
      case 'summary': {
        const verification = v.verification ? readJson<Verification>(v.verification) : undefined;
        io.out(renderSummary(readJson<FactoryRecord>(need('record')), verification));
        return 0;
      }
      case 'sandbox-check': {
        const name = v.config ? loadConfig(read(v.config)).model.secret : 'ANTHROPIC_API_KEY';
        const keyFile = io.env[`${name}_FILE`] ?? '';
        const key = loadModelKey(io.env, name);
        if (!key) throw new UsageError(`sandbox-check needs ${name} or ${name}_FILE (a canary)`);
        const hosts = (v.hosts ?? '').split(',').filter(Boolean);
        const probe = fileURLToPath(new URL('./sandbox-probe.mjs', import.meta.url));
        // The probe gets a salted fingerprint of the key, never the key, and computes the same for
        // every value it finds. PBKDF2 with a per-run salt: the argument reveals nothing reusable.
        const salt = randomBytes(16).toString('hex');
        const fingerprint = pbkdf2Sync(key, salt, PROBE_ITERATIONS, 32, 'sha256').toString('hex');
        const r = await checkRunner(need('root'))([
          process.execPath,
          probe,
          salt,
          fingerprint,
          keyFile,
          ...hosts,
        ]);
        let p: ProbeResult;
        try {
          p = JSON.parse(r.stdout) as ProbeResult;
        } catch {
          io.out(`the probe did not report: ${`${r.stderr}${r.error ?? ''}`.slice(-2_000)}`);
          return 1;
        }
        const problems = [
          ...p.keyIn.map((where) => `the key is visible in ${where}`),
          ...(p.keyFileReadable ? ['the key file is readable'] : []),
          ...(p.sudo ? ['the check can use sudo'] : []),
          ...p.reachable.map((h) => `the check reached ${h}`),
        ];
        io.out(
          `check ran as uid ${p.uid}; read ${p.environRead} process environments, denied ${p.environDenied}; ` +
            `blocked: ${hosts.filter((h) => !p.reachable.includes(h)).join(', ') || 'none tested'}`,
        );
        for (const problem of problems) io.out(`  ${problem}`);
        io.out(problems.length ? 'sandbox-check: NOT isolated' : 'sandbox-check: isolated');
        return problems.length ? 1 : 0;
      }
      default:
        io.err(USAGE);
        return 2;
    }
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`software-factory: ${e.message}`);
      return 2;
    }
    io.err(`software-factory: ${(e as Error).message}`);
    return 1;
  }
}
