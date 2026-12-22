import { NO_FILE, type FixVerdict } from './verify.js';

/** Where a finding is: the file, with the line when there is one. */
export const where = (f: { file: string; line?: number }): string =>
  f.line === undefined ? f.file : `${f.file}:${f.line}`;

const PLACEHOLDERS: readonly string[] = Object.values(NO_FILE);

/** The report a person reads: the verdict, then one line per finding. */
export function formatReport(result: FixVerdict): string {
  if (result.verdict === 'pass') {
    return 'fix-verifier: pass (no sign of a weakened check; this does not prove the fix is correct)';
  }
  const n = result.findings.length;
  return [
    `fix-verifier: ${result.verdict} (${n} finding${n === 1 ? '' : 's'})`,
    ...result.findings.map((f) => `  ${f.verdict.padEnd(11)}  ${f.rule} ${where(f)}  ${f.reason}`),
  ].join('\n');
}

// Workflow command escaping, as GitHub's toolkit does it. File names come from the diff, which is
// untrusted, so a name must not be able to end one command and start another.
const escapeData = (s: string): string =>
  s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (s: string): string =>
  escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

/** One GitHub workflow annotation per finding: an error for a reject, a warning for needs-human. */
export function formatAnnotations(result: FixVerdict): string[] {
  return result.findings.map((f) => {
    const props = [
      ...(PLACEHOLDERS.includes(f.file) ? [] : [`file=${escapeProperty(f.file)}`]),
      ...(f.line === undefined ? [] : [`line=${f.line}`]),
      `title=${escapeProperty(`${f.rule} ${f.name}`)}`,
    ];
    const level = f.verdict === 'reject' ? 'error' : 'warning';
    return `::${level} ${props.join(',')}::${escapeData(f.reason)}`;
  });
}
