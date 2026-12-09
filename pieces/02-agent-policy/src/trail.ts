import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { auditLines, sha256Hex, verifyAuditLines } from '@adl/shared';
import type { AuditRecord } from '@adl/shared';
import { AUDIT_ACTOR } from './audit-schema.js';

/**
 * The exported audit trail: the local hash-chained log, copied into the repository in segments so
 * CI can check it and sign it. Layout: `<dir>/<chain id>/<start index, 8 digits>.jsonl`. The chain
 * id is the first 12 hex digits of the hash of the log's first line, so each machine's log is its
 * own chain. Lines are copied byte for byte, so every prevHash still verifies.
 */

const SEGMENT = /^(\d{8})\.jsonl$/;

export const PREDICATE_TYPE = 'https://github.com/frankTurtle/rollcage/agent-audit/v1';

export const chainId = (firstLine: string) => sha256Hex(firstLine).slice(0, 12);

interface Segment {
  name: string;
  start: number;
  lines: string[];
}

function readSegments(chainDir: string): { segments: Segment[]; stray: string[] } {
  const segments: Segment[] = [];
  const stray: string[] = [];
  for (const name of readdirSync(chainDir).sort()) {
    const m = SEGMENT.exec(name);
    if (!m) {
      stray.push(name);
      continue;
    }
    segments.push({
      name,
      start: Number(m[1]),
      lines: auditLines(readFileSync(join(chainDir, name), 'utf8')),
    });
  }
  return { segments, stray };
}

export interface ExportResult {
  chain: string;
  /** The new segment file, or null when there was nothing new to export. */
  written: string | null;
  records: number;
  total: number;
}

/**
 * Copy the records not yet exported into a new segment. Refuses when the local log does not
 * start with exactly what was exported before: that means the log was edited, truncated or
 * replaced, and a new segment would hide it.
 */
export function exportTrail(logPath: string, outDir: string): ExportResult {
  const lines = auditLines(readFileSync(logPath, 'utf8'));
  if (lines.length === 0) throw new Error(`${logPath} has no records`);
  const chain = verifyAuditLines(lines);
  if (!chain.ok) throw new Error(`${logPath}: hash chain broken at line ${chain.brokenAt}`);

  const id = chainId(lines[0] as string);
  const chainDir = join(outDir, id);
  mkdirSync(chainDir, { recursive: true });
  const exported = readSegments(chainDir).segments.flatMap((s) => s.lines);
  const diverged = exported.findIndex((line, i) => lines[i] !== line);
  if (diverged >= 0 || exported.length > lines.length) {
    const at = diverged >= 0 ? diverged + 1 : lines.length + 1;
    throw new Error(
      `${logPath} no longer matches the exported trail at record ${at}: the local log was edited or truncated`,
    );
  }
  const fresh = lines.slice(exported.length);
  if (fresh.length === 0) return { chain: id, written: null, records: 0, total: lines.length };
  const file = join(chainDir, `${String(exported.length).padStart(8, '0')}.jsonl`);
  writeFileSync(file, `${fresh.join('\n')}\n`, { flag: 'wx' });
  return { chain: id, written: file, records: fresh.length, total: lines.length };
}

export interface ChainReport {
  id: string;
  records: number;
  segments: number;
  /** sha256 of the last exported line. */
  head: string;
  sessions: number;
  allowed: number;
  denied: number;
  /** Allowed calls with no post record anywhere later in the chain, outside the last segment. */
  unfinished: string[];
  /** Allowed calls in the last segment still waiting for their post record (normal mid-session). */
  pending: string[];
}

export interface TrailReport {
  ok: boolean;
  problems: string[];
  chains: ChainReport[];
}

/** Calls the pre hook allowed, and which of them have a post record. */
function calls(lines: string[]) {
  const sessions = new Set<string>();
  const allowed: { id: string; index: number }[] = [];
  const finished = new Set<string>();
  let denied = 0;
  for (const [index, line] of lines.entries()) {
    const r = JSON.parse(line) as AuditRecord;
    if (r.actor !== AUDIT_ACTOR) continue;
    const d = r.detail ?? {};
    if (typeof d['session'] === 'string') sessions.add(d['session']);
    const id = typeof d['toolUseId'] === 'string' ? d['toolUseId'] : `line ${index + 1}`;
    if (r.action === 'pre-tool-use' && r.decision === 'deny') denied++;
    else if (r.action === 'pre-tool-use') allowed.push({ id, index });
    else if (r.action === 'post-tool-use') finished.add(id);
  }
  return { sessions: sessions.size, allowed, finished, denied };
}

function checkChain(dir: string, id: string, problems: string[]): ChainReport | undefined {
  const fail = (msg: string) => {
    problems.push(`${id}: ${msg}`);
    return undefined;
  };
  const { segments, stray } = readSegments(join(dir, id));
  if (stray.length) return fail(`unexpected files ${stray.join(', ')}`);
  if (segments.length === 0) return fail('no segments');

  let expectedStart = 0;
  for (const s of segments) {
    if (s.lines.length === 0) return fail(`${s.name} is empty`);
    if (s.start !== expectedStart) {
      return fail(
        `${s.name} starts at record ${s.start} but the segments before it end at ${expectedStart}: records are missing or overlap`,
      );
    }
    expectedStart += s.lines.length;
  }
  const lines = segments.flatMap((s) => s.lines);
  if (chainId(lines[0] as string) !== id) {
    return fail(
      'the first record does not match the chain id: the start of the trail was replaced',
    );
  }
  const chain = verifyAuditLines(lines);
  if (!chain.ok) {
    let line = chain.brokenAt as number;
    let seg = segments[0] as Segment;
    for (const s of segments) {
      seg = s;
      if (line <= s.lines.length) break;
      line -= s.lines.length;
    }
    return fail(
      `hash chain broken in ${seg.name} at line ${line}: a record was edited, removed or inserted`,
    );
  }

  const lastStart = (segments.at(-1) as Segment).start;
  const c = calls(lines);
  const open = c.allowed.filter((a) => !c.finished.has(a.id));
  const unfinished = open.filter((a) => a.index < lastStart).map((a) => a.id);
  if (unfinished.length) {
    problems.push(
      `${id}: ${unfinished.length} allowed call(s) never got a post record: ${unfinished.slice(0, 5).join(', ')}`,
    );
  }
  return {
    id,
    records: lines.length,
    segments: segments.length,
    head: chain.head as string,
    sessions: c.sessions,
    allowed: c.allowed.length,
    denied: c.denied,
    unfinished,
    pending: open.filter((a) => a.index >= lastStart).map((a) => a.id),
  };
}

/**
 * The files under `dir` that changed between `baseRef` and the working tree other than by being
 * added. Exported segments are history: once merged, they may only be added to.
 */
export function changedSinceBase(dir: string, baseRef: string, cwd = process.cwd()): string[] {
  const out = execFileSync('git', ['diff', '--name-status', '--no-renames', baseRef, '--', dir], {
    cwd,
    encoding: 'utf8',
  });
  return out
    .split('\n')
    .filter(Boolean)
    .filter((l) => !l.startsWith('A\t'));
}

/** Check every chain in an exported trail. `baseRef` also checks that merged history is unchanged. */
export function verifyTrail(
  dir: string,
  options: { baseRef?: string; cwd?: string } = {},
): TrailReport {
  const problems: string[] = [];
  if (options.baseRef) {
    for (const line of changedSinceBase(dir, options.baseRef, options.cwd)) {
      problems.push(
        `exported history changed since ${options.baseRef}: ${line.replace('\t', ' ')}`,
      );
    }
  }
  const chains: ChainReport[] = [];
  if (!existsSync(dir)) {
    return { ok: problems.length === 0, problems, chains };
  }
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!entry.isDirectory()) {
      if (entry.name !== 'README.md') problems.push(`unexpected file ${entry.name}`);
      continue;
    }
    const report = checkChain(dir, entry.name, problems);
    if (report) chains.push(report);
  }
  return { ok: problems.length === 0, problems, chains };
}

/** The in-toto predicate CI signs: what was verified, and the head of every chain. */
export function buildPredicate(report: TrailReport, commit: string | undefined) {
  if (!report.ok) throw new Error('only a verified trail can be signed');
  return {
    commit: commit ?? null,
    chains: report.chains.map(
      ({ id, records, segments, head, sessions, allowed, denied, pending }) => ({
        id,
        records,
        segments,
        head,
        sessions,
        allowed,
        denied,
        pending: pending.length,
      }),
    ),
  };
}

export function formatTrail(r: TrailReport): string {
  const rows = r.chains.map(
    (c) =>
      `  ${c.id}: ${c.records} records in ${c.segments} segment(s), ${c.sessions} session(s), ` +
      `${c.allowed} allowed, ${c.denied} blocked, ${c.pending.length} pending, head ${c.head.slice(0, 16)}`,
  );
  return [
    r.ok ? 'agent audit trail verified' : 'agent audit trail FAILED',
    ...(rows.length ? rows : ['  no exported chains']),
    ...r.problems.map((p) => `  FAIL ${p}`),
  ].join('\n');
}

export interface Reconciliation {
  session: string | null;
  /** tool_use ids in the transcript. */
  transcript: number;
  /** of those, ids with a pre-tool-use record in the audit log. */
  observed: number;
  unobserved: string[];
}

/** Every `{type: 'tool_use', id}` in a value, at any depth. */
function toolUseIds(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const v of value) toolUseIds(v, into);
  } else if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if (o['type'] === 'tool_use' && typeof o['id'] === 'string') into.add(o['id']);
    for (const v of Object.values(o)) toolUseIds(v, into);
  }
}

/**
 * Compare the tool calls Claude Code wrote to its own session transcript with the ones the hook
 * logged. The transcript is written by Claude Code, not by the hook, so a call that is in the
 * transcript and not in the log is a call the hook never saw (hooks switched off, a crash, a
 * permission deny rule, or an edited log). The transcript format is not documented; this reads
 * any `tool_use` object with an `id`, at any depth.
 */
export function reconcile(logText: string, transcriptText: string): Reconciliation {
  const ids = new Set<string>();
  let session: string | null = null;
  for (const line of auditLines(transcriptText)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const sid = (parsed as Record<string, unknown>)['sessionId'];
    if (session === null && typeof sid === 'string') session = sid;
    toolUseIds(parsed, ids);
  }
  const seen = new Set<string>();
  for (const line of auditLines(logText)) {
    const r = JSON.parse(line) as AuditRecord;
    const id = r.detail?.['toolUseId'];
    if (r.actor === AUDIT_ACTOR && r.action === 'pre-tool-use' && typeof id === 'string')
      seen.add(id);
  }
  const unobserved = [...ids].filter((id) => !seen.has(id));
  return { session, transcript: ids.size, observed: ids.size - unobserved.length, unobserved };
}
