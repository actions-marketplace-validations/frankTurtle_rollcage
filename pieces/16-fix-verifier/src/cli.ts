import { parseArgs } from 'node:util';
import { formatAnnotations, formatReport } from './format.js';
import type { Verdict } from './rules.js';
import { verifyFix } from './verify.js';

export interface CliDeps {
  out: (text: string) => void;
  err: (text: string) => void;
  /** Reads a file as UTF-8 text. Throws if it cannot. */
  readFile: (path: string) => string;
  readStdin: () => string;
  writeFile: (path: string, text: string) => void;
}

const USAGE = `Usage:
  fix-verifier check --diff FILE|- [--json] [--github] [--report FILE]

Reads a unified diff (FILE, or - for stdin) and prints a verdict on whether the change shows a known
sign of making a check pass without fixing it. --report also writes the result as JSON to FILE.
The rules are fixed; no option relaxes them.

Exit codes: 0 pass, 1 reject, 3 needs-human, 2 usage error or unreadable diff file.`;

export const EXIT: Record<Verdict, number> = { pass: 0, reject: 1, 'needs-human': 3 };

export function runCli(argv: string[], deps: CliDeps): number {
  const [command, ...rest] = argv;
  try {
    if (command !== 'check')
      throw new Error(command ? `unknown command: ${command}` : 'no command');
    const { values } = parseArgs({
      args: rest,
      options: {
        diff: { type: 'string' },
        json: { type: 'boolean' },
        github: { type: 'boolean' },
        report: { type: 'string' },
      },
    });
    if (!values.diff) throw new Error('--diff is required');
    const text = values.diff === '-' ? deps.readStdin() : deps.readFile(values.diff);
    const result = verifyFix(text);
    const json = JSON.stringify(result, null, 2);
    if (values.report) deps.writeFile(values.report, `${json}\n`);
    deps.out(values.json ? json : formatReport(result));
    if (values.github) for (const line of formatAnnotations(result)) deps.out(line);
    return EXIT[result.verdict];
  } catch (error) {
    deps.err(`error: ${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return 2;
  }
}
