import { readFileSync, rmSync } from 'node:fs';
import type { FactoryRecord } from './factory.js';

/**
 * Read the model key. The workflow writes it to a 0600 file and passes only the path, in
 * `<NAME>_FILE`, so the key is in no process environment that a check could read through
 * /proc/<pid>/environ. The file is deleted once read; after that the key lives only in this
 * process's memory. A key set directly in `<NAME>` still works, for local runs.
 */
export function loadModelKey(
  env: Record<string, string | undefined>,
  name: string,
): string | undefined {
  const direct = env[name];
  if (direct) return direct;
  const file = env[`${name}_FILE`];
  if (!file) return undefined;
  const key = readFileSync(file, 'utf8').trim();
  rmSync(file, { force: true });
  return key || undefined;
}

/**
 * The key as it could appear in text: plain, hex, and base64 or base64url at each of the three byte
 * alignments, so an encoding of any text that contains the key contains one of these.
 */
export function keyEncodings(key: string): string[] {
  const bytes = Buffer.from(key, 'utf8');
  const out = new Set([key, bytes.toString('hex'), bytes.toString('hex').toUpperCase()]);
  for (let skip = 0; skip < 3; skip++) {
    const aligned = bytes.subarray(skip, skip + 3 * Math.floor((bytes.length - skip) / 3));
    if (aligned.length < 12) continue;
    out.add(aligned.toString('base64'));
    out.add(aligned.toString('base64url'));
  }
  return [...out];
}

/** High-confidence secret shapes, as gitleaks would flag them. Values are never reported. */
const SECRET_SHAPES: [string, RegExp][] = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
];

/**
 * Why a record must not be stored, or an empty list. The record is uploaded as a workflow artifact,
 * which anyone who can read a public repository can download, so it is checked before it is
 * written: the whole record (patch, ledger, check output) for the model key in any encoding above,
 * and the changed files for anything shaped like a credential. Problems name the kind and the file,
 * never the value.
 */
export function recordLeaks(record: FactoryRecord, key: string | undefined): string[] {
  const problems: string[] = [];
  if (key) {
    const text = JSON.stringify(record);
    // JSON escaping cannot change a key, hex or base64 (no quotes, backslashes or control chars).
    if (keyEncodings(key).some((k) => text.includes(k)))
      problems.push('the record contains the model key');
  }
  for (const [path, content] of Object.entries(record.changes)) {
    for (const [kind, shape] of SECRET_SHAPES) {
      if (shape.test(content)) problems.push(`${path} contains something shaped like a ${kind}`);
    }
  }
  return problems;
}
