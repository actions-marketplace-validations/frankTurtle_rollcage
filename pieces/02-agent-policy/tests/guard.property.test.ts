// Property-based (fuzz) tests: the guard must fail closed on any input, not just the cases we thought of.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { loadPolicyConfig } from '../src/config.ts';
import { evaluate } from '../src/guard.ts';
import { parseShell, ShellParseError } from '../src/shell.ts';

const ctx = { projectDir: '/repo', home: '/home/dev', config: loadPolicyConfig() };
const bash = (command: unknown) =>
  evaluate({ tool_name: 'Bash', tool_input: { command }, cwd: '/repo' }, ctx);

// Strings biased toward shell syntax so the fuzzer reaches quoting, substitution and redirect code.
const shellChars = fc.constantFrom(
  ...' \n\t"\'\\$()`|&;<>#{}ab./-=*~01'.split(''),
  'EOF',
  'cat',
  'git',
  '.env',
);
const shellish = fc.oneof(
  fc.string(),
  fc.array(shellChars, { maxLength: 60 }).map((a) => a.join('')),
);

// Commands that are allowed on their own, used as harmless prefixes.
const safe = fc.constantFrom('ls -la', 'git status', 'pnpm test', 'echo hi', 'cd src', 'true');
const sep = fc.constantFrom(' && ', ' || ', '; ', ' | ', '\n', ' & ');
const word = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/);

describe('property: parser and guard never crash', () => {
  it('parseShell returns segments or throws ShellParseError, and a rejected command is denied', () => {
    fc.assert(
      fc.property(shellish, (cmd) => {
        try {
          expect(Array.isArray(parseShell(cmd))).toBe(true);
        } catch (e) {
          expect(e).toBeInstanceOf(ShellParseError);
          expect(bash(cmd).allow).toBe(false); // fail closed
        }
      }),
      { numRuns: 1000 },
    );
  });

  it('evaluate always returns a decision, and a denial always names its rule', () => {
    fc.assert(
      fc.property(fc.oneof(shellish, fc.anything()), (cmd) => {
        const d = bash(cmd);
        expect(typeof d.allow).toBe('boolean');
        if (!d.allow) expect(d.rule).toBeTruthy();
      }),
      { numRuns: 1000 },
    );
  });
});

describe('property: harmless prefixes do not hide a blocked command', () => {
  it('secret reads stay denied after any chain of allowed commands', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(safe, sep), { maxLength: 4 }), (chain) => {
        const prefix = chain.map(([c, s]) => c + s).join('');
        const d = bash(`${prefix}cat .env`);
        expect(d.allow).toBe(false);
        expect(d.rule).toBe('secret-read');
      }),
    );
  });

  it('force pushes stay denied for any remote and branch name', () => {
    fc.assert(
      fc.property(
        safe,
        sep,
        word,
        word,
        fc.constantFrom('--force', '-f', '--force-with-lease'),
        (c, s, remote, branch, flag) => {
          const d = bash(`${c}${s}git push ${flag} ${remote} ${branch}`);
          expect(d.allow).toBe(false);
          expect(d.rule).toBe('force-push');
        },
      ),
    );
  });
});
