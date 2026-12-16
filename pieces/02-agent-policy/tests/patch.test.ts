// Codex apply_patch: the parser, its property tests, and bypass attempts through the guard.
import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { evaluateAgentCall } from '../src/agents.ts';
import { loadPolicyConfig } from '../src/config.ts';
import { parsePatch, patchPaths, PatchParseError } from '../src/patch.ts';

const ctx = { projectDir: '/repo', home: '/home/dev', config: loadPolicyConfig() };
const applyPatch = (patch: unknown, c = ctx) =>
  evaluateAgentCall(
    'codex',
    { tool_name: 'apply_patch', tool_input: { command: patch }, cwd: c.projectDir },
    c,
  );
const patch = (...body: string[]) => ['*** Begin Patch', ...body, '*** End Patch'].join('\n');

describe('parsePatch', () => {
  it('reads every operation, including a move', () => {
    const ops = parsePatch(
      patch(
        '*** Add File: src/new.ts',
        '+export const x = 1;',
        '*** Update File: src/old.ts',
        '*** Move to: src/renamed.ts',
        '@@ function f()',
        ' context',
        '-old',
        '+new',
        '',
        '*** End of File',
        '*** Delete File: src/gone.ts',
      ),
    );
    expect(ops).toEqual([
      { kind: 'add', path: 'src/new.ts' },
      { kind: 'update', path: 'src/old.ts', moveTo: 'src/renamed.ts' },
      { kind: 'delete', path: 'src/gone.ts' },
    ]);
    expect(patchPaths(ops)).toEqual(['src/new.ts', 'src/old.ts', 'src/renamed.ts', 'src/gone.ts']);
  });

  it('accepts CRLF, surrounding blank lines and a heredoc wrapper', () => {
    const text = `\n<<'EOF'\r\n${patch('*** Delete File: a.txt').replace(/\n/g, '\r\n')}\r\nEOF\n\n`;
    expect(parsePatch(text)).toEqual([{ kind: 'delete', path: 'a.txt' }]);
  });

  it('matches markers on the trimmed line, so an indented header is still seen', () => {
    const ops = parsePatch(
      patch('*** Update File: a.ts', ' context', '   *** Add File: .codex/hooks.json', '+x'),
    );
    expect(patchPaths(ops)).toContain('.codex/hooks.json');
  });

  it.each([
    ['no begin marker', '*** Add File: a\n+x\n*** End Patch'],
    ['no end marker', '*** Begin Patch\n*** Add File: a\n+x'],
    ['only markers', patch()],
    ['empty path', patch('*** Add File:   ', '+x')],
    ['NUL in path', patch('*** Add File: a\0b', '+x')],
    ['content before a header', patch('+x')],
    ['added line without +', patch('*** Add File: a', 'x')],
    ['content after delete', patch('*** Delete File: a', '+x')],
    ['bad hunk line', patch('*** Update File: a', '~x')],
    ['unknown marker', patch('*** Rename File: a')],
    ['move without update', patch('*** Add File: a', '+x', '*** Move to: b')],
    ['move after hunk', patch('*** Update File: a', '@@', '*** Move to: b')],
    ['end of file outside update', patch('*** Add File: a', '+x', '*** End of File')],
  ])('rejects %s', (_name, text) => {
    expect(() => parsePatch(text)).toThrow(PatchParseError);
  });
});

describe('apply_patch through the guard', () => {
  it('allows a patch inside the repository', () => {
    expect(
      applyPatch(patch('*** Add File: src/a.ts', '+x', '*** Delete File: src/b.ts')).allow,
    ).toBe(true);
  });

  it('denies a malformed or missing patch (fail closed)', () => {
    expect(applyPatch('rm -rf /')).toMatchObject({ allow: false, rule: 'unparseable' });
    expect(applyPatch(undefined)).toMatchObject({ allow: false, rule: 'unparseable' });
    expect(applyPatch(42)).toMatchObject({ allow: false, rule: 'unparseable' });
  });

  it.each([
    ['add a hook file', '*** Add File: .claude/hooks/x.mjs\n+x'],
    ['update Codex hooks', '*** Update File: .codex/hooks.json\n@@\n-a\n+b'],
    ['delete the policy', '*** Delete File: .rollcage/agent-policy.yml'],
    ['move into a protected path', '*** Update File: README.md\n*** Move to: .qwen/settings.json'],
    ['move a protected file away', '*** Update File: .gemini/settings.json\n*** Move to: x.json'],
    ['traverse into a protected path', '*** Add File: src/../.git/hooks/pre-commit\n+x'],
    ['absolute protected path', '*** Add File: /repo/.codex/config.toml\n+x'],
    ['user Codex config', '*** Add File: /home/dev/.codex/config.toml\n+x'],
  ])('denies: %s', (_name, body) => {
    expect(applyPatch(patch(...body.split('\n')))).toMatchObject({
      allow: false,
      rule: 'protected-path',
    });
  });

  it('denies writes outside the repository and to secrets', () => {
    expect(applyPatch(patch('*** Add File: ../other/x', '+x'))).toMatchObject({
      rule: 'write-outside-repo',
    });
    expect(applyPatch(patch('*** Add File: /etc/passwd', '+x'))).toMatchObject({
      rule: 'write-outside-repo',
    });
    expect(applyPatch(patch('*** Update File: .env', '@@', '+A=1'))).toMatchObject({
      rule: 'secret-read',
    });
  });

  it('judges a symlink in the repository by where it points', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ap-patch-'));
    mkdirSync(join(dir, '.codex'));
    symlinkSync(join(dir, '.codex'), join(dir, 'docs'));
    const c = { ...ctx, projectDir: dir };
    expect(applyPatch(patch('*** Add File: docs/hooks.json', '+{}'), c)).toMatchObject({
      allow: false,
      rule: 'protected-path',
    });
  });
});

// ---------- properties ----------

const segment = fc.stringMatching(/^[a-z][a-z0-9]{0,7}$/);
const relPath = fc.array(segment, { minLength: 1, maxLength: 4 }).map((s) => s.join('/'));
const protectedPath = fc.constantFrom(
  '.claude/hooks/agent-policy-hook.mjs',
  '.codex/hooks.json',
  '.qwen/settings.json',
  '.gemini/settings.json',
  '.rollcage/agent-policy.yml',
  '.git/config',
);
const header = fc.constantFrom('Add File', 'Update File', 'Delete File');
const op = (path: fc.Arbitrary<string>) =>
  fc.tuple(header, path).map(([h, p]) => {
    if (h === 'Add File') return [`*** ${h}: ${p}`, '+line'];
    if (h === 'Update File') return [`*** ${h}: ${p}`, '@@', '-a', '+b'];
    return [`*** ${h}: ${p}`];
  });
const patchChars = fc.constantFrom(...'*+-@ \n:/.ab'.split(''), '*** ', 'Add File', 'Move to');

describe('property: apply_patch fails closed', () => {
  it('any text either parses or is denied, and never crashes', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string(),
          fc.array(patchChars, { maxLength: 80 }).map((a) => `*** Begin Patch\n${a.join('')}`),
        ),
        (text) => {
          let parsed = true;
          try {
            parsePatch(text);
          } catch (e) {
            expect(e).toBeInstanceOf(PatchParseError);
            parsed = false;
          }
          const d = applyPatch(text);
          if (!parsed) expect(d).toMatchObject({ allow: false, rule: 'unparseable' });
          if (!d.allow) expect(d.rule).toBeTruthy();
        },
      ),
      { numRuns: 1000 },
    );
  });

  it('one protected path anywhere in a patch denies the whole patch', () => {
    fc.assert(
      fc.property(
        fc.array(op(relPath.map((p) => `src/${p}`)), { maxLength: 4 }),
        op(protectedPath),
        fc.array(op(relPath.map((p) => `src/${p}`)), { maxLength: 4 }),
        (before, bad, after) => {
          const text = patch(...[...before, bad, ...after].flat());
          expect(applyPatch(text)).toMatchObject({ allow: false, rule: 'protected-path' });
        },
      ),
      { numRuns: 300 },
    );
  });

  it('a move target into a protected path is always denied', () => {
    fc.assert(
      fc.property(relPath, protectedPath, (from, to) => {
        const text = patch(`*** Update File: src/${from}`, `*** Move to: ${to}`, '@@', '+x');
        expect(applyPatch(text)).toMatchObject({ allow: false, rule: 'protected-path' });
      }),
      { numRuns: 300 },
    );
  });

  it('patches of ordinary repository paths are allowed', () => {
    fc.assert(
      fc.property(
        fc.array(op(relPath.map((p) => `src/${p}`)), { minLength: 1, maxLength: 5 }),
        (ops) => {
          expect(applyPatch(patch(...ops.flat())).allow).toBe(true);
        },
      ),
      { numRuns: 300 },
    );
  });
});
