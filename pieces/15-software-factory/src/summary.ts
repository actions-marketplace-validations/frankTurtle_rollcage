import { toolSequence } from 'escapement';
import type { FactoryRecord } from './factory.js';
import { decisionsIn } from './receipt.js';
import { where } from '@adl/fix-verifier/src/format.ts';
import type { Verification } from './verify.js';

const MAX = 60_000;
const MAX_FINDINGS = 50;
const code = (text: string) => `\`${text.replace(/`/g, "'")}\``;

/** Markdown for the draft PR body or the issue comment. Plain text from the run is quoted, never rendered as instructions. */
export function renderSummary(record: FactoryRecord, verification?: Verification): string {
  const lines = [
    `### Software factory run for #${record.issue}: ${record.status}`,
    '',
    `- Branch: ${code(record.branch)} from ${code(record.baseSha.slice(0, 12))}`,
  ];
  if (record.ledger) {
    const u = record.ledger.usage;
    const tools = toolSequence(record.ledger);
    lines.push(
      `- Ledger: ${code(record.ledgerDigest ?? '')} (run ${code(record.ledger.runId)})`,
      `- Usage: ${u.modelCalls} model calls, ${u.toolCalls} tool calls, ${u.totalTokens} tokens`,
      `- Tools in order: ${tools.length ? tools.map(code).join(', ') : 'none'}`,
    );
    for (const d of decisionsIn(record.ledger)) {
      lines.push(`- Decision: ${d.approved ? 'approved' : 'declined'} by ${code(d.by)}`);
    }
  }
  const changed = Object.keys(record.changes);
  lines.push(`- Files changed: ${changed.length ? changed.map(code).join(', ') : 'none'}`);
  for (const p of record.pending)
    lines.push(`- Waiting on: ${code(p.path)}, reason given: ${code(p.reason.slice(0, 300))}`);
  if (verification) {
    lines.push(
      '',
      `**Independent verification: ${verification.passed ? 'passed' : 'failed'}.** Risk ${verification.risk.level} (${verification.risk.score}); ${verification.route}: ${verification.routeReason}.`,
    );
    for (const r of verification.results) lines.push(`- ${r.piece} ${r.name}: ${r.outcome}`);
    lines.push(`- 16 fix verifier: ${verification.fix.verdict}`);
    // File names and reasons come from the diff, so they are quoted as code.
    const { findings } = verification.fix;
    for (const f of findings.slice(0, MAX_FINDINGS))
      lines.push(`  - ${f.verdict} ${f.rule} ${code(where(f))}: ${code(f.reason)}`);
    if (findings.length > MAX_FINDINGS)
      lines.push(`  - and ${findings.length - MAX_FINDINGS} more, in verification.json`);
    const { evidence } = verification;
    if (!evidence) lines.push('- Fix evidence: not gathered');
    else {
      const { findings: secrets, regression } = evidence;
      const why = (e: { reason?: string; summary?: string }) => code(e.summary ?? e.reason ?? '');
      lines.push(`- Fix evidence, secrets before and after: ${secrets.outcome} (${why(secrets)})`);
      // Rule and file names come from the repository, so they are quoted. No secret is in them.
      if ('secrets' in secrets)
        for (const s of secrets.secrets
          .filter((x) => x.status !== 'unchanged')
          .slice(0, MAX_FINDINGS))
          lines.push(
            `  - ${s.status} ${code(`${s.rule} ${s.file}:${s.line}`)} fingerprint ${code(s.fingerprint)}${s.at ? `, now at ${code(s.at)}` : ''}`,
          );
      lines.push(
        `- Fix evidence, tests on the old code: ${regression.outcome} (${why(regression)})`,
      );
    }
    for (const f of verification.failures) lines.push(`- Failed: ${code(f)}`);
  }
  lines.push(
    '',
    'Agent summary or halt reason (untrusted model output, quoted):',
    '',
    '```text',
    record.reason.replace(/```/g, "'''"),
    '```',
  );
  // Only a run that may still become a PR gets the PR note: not one that failed verification.
  if (record.status === 'completed' && verification?.passed !== false) {
    lines.push(
      '',
      'The agent cannot approve or merge this PR. A person reviews it; branch protection decides.',
    );
  }
  const text = `${lines.join('\n')}\n`;
  return text.length > MAX ? `${text.slice(0, MAX)}\n[summary cut]\n` : text;
}
