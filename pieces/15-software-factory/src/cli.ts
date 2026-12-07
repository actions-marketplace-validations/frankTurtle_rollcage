import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { AnthropicLlm, type CommandResult } from '@adl/shared';
import { parseLedger, scriptedProvider, type ModelProvider, type ScriptedTurn } from 'escapement';
import { jsonSchema, loadConfig, type FactoryConfig } from './config.js';
import { guardedFetch } from './egress.js';
import { recordDigest, refused, resumeFactory, runFactory, type FactoryRecord } from './factory.js';
import { decideIntake, type LabelEvent } from './intake.js';
import { claudeProvider } from './provider.js';
import { buildPredicate, checkReceipt } from './receipt.js';
import { renderSummary } from './summary.js';
import type { CheckRunner } from './tools.js';
import {
  changedPathsOf,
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
}

const USAGE = `software-factory <command> [options]

  schema                                          print the JSON Schema for factory.yaml
  validate  --config F                            check factory.yaml
  intake    --config F --event F --permission P   decide whether a label event starts or resumes a run
  run       --config F --event F --root D --base-sha S --out F [--model claude|script --script F]
  resume    --config F --record F --digest D --decision approve|decline --by LOGIN --root D --out F [--model ...]
  digest    --record F                            print the record digest a resume must match
  apply     --record F --root D                   write a completed run's changes into a checkout
  checks    --config F --root D                   run the configured checks (no shell, no secrets)
  verify    --config F --results F --diff F [--risk-config F] --out F
  receipt   --record F --verification F [--sbom F] --predicate F
  check-receipt --statement F --patch F --record F [--sbom F]
  summary   --record F [--verification F]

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
  sbom: { type: 'string' },
  patch: { type: 'string' },
  predicate: { type: 'string' },
  statement: { type: 'string' },
} as const;

class UsageError extends Error {}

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

/** The real check runner: no shell, the repository as cwd, and an environment with no secrets in it. */
export function processCheckRunner(
  root: string,
  env: Record<string, string | undefined>,
): CheckRunner {
  const safeEnv: Record<string, string> = { CI: 'true' };
  for (const key of ['PATH', 'HOME', 'LANG', 'TMPDIR', 'RUNNER_TEMP']) {
    const v = env[key];
    if (v) safeEnv[key] = v;
  }
  return ([cmd, ...args]) =>
    new Promise<CommandResult>((resolve) => {
      execFile(
        cmd as string,
        args,
        { cwd: root, env: safeEnv, timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024 },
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

  const provider = (config: FactoryConfig): ModelProvider => {
    const mode = v.model ?? 'claude';
    if (mode === 'script') return scriptedProvider(readJson<ScriptedTurn[]>(need('script')));
    if (mode !== 'claude') throw new UsageError('--model must be claude or script');
    if (io.provider) return io.provider(config);
    const env = { ...io.env, ANTHROPIC_API_KEY: io.env[config.model.secret] };
    return claudeProvider(new AnthropicLlm(env, guardedFetch(config.sandbox.egressAllow)), {
      ...(config.model.model ? { model: config.model.model } : {}),
    });
  };
  const checkRunner = (root: string) => io.runCheck?.(root) ?? processCheckRunner(root, io.env);
  const finish = (record: FactoryRecord) => {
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
