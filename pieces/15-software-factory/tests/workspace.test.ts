import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Workspace } from '../src/workspace.js';
import { tmp } from './helpers.js';

describe('workspace paths', () => {
  it.each(['', '/etc/passwd', '../x', 'a/../../x', 'a//b', './a', 'a\\b', '.git/config', 'a\0b'])(
    'refuses %j',
    (p) => {
      expect(() => Workspace.checkPath(p)).toThrow();
    },
  );
});

describe('in-memory workspace', () => {
  it('reads, lists, searches, writes and reports changes and a diff', () => {
    const ws = Workspace.inMemory({ 'b.txt': 'one\n', 'a.txt': 'two\n' });
    expect(ws.list()).toEqual(['a.txt', 'b.txt']);
    expect(ws.search('two')).toEqual(['a.txt']);
    expect(() => ws.search('')).toThrow();
    expect(() => ws.read('nope')).toThrow(/no such file/);
    ws.write('a.txt', 'three\n');
    ws.write('new.txt', 'hi\n');
    ws.write('b.txt', 'x\n');
    ws.write('b.txt', 'one\n');
    expect(ws.changes()).toEqual({ 'a.txt': 'three\n', 'new.txt': 'hi\n' });
    expect(ws.diff()).toContain('+three');
    expect(ws.diff()).toContain('new file mode');
    const other = Workspace.inMemory({ 'a.txt': 'two\n' });
    other.apply(ws.changes());
    expect(other.changes()).toEqual(ws.changes());
  });
});

describe('disk workspace', () => {
  it('works on a real directory and skips .git and node_modules', () => {
    const root = tmp();
    mkdirSync(join(root, '.git'));
    writeFileSync(join(root, '.git/HEAD'), 'x');
    mkdirSync(join(root, 'node_modules/p'), { recursive: true });
    writeFileSync(join(root, 'node_modules/p/i.js'), 'x');
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src/a.ts'), 'a');
    const ws = Workspace.onDisk(root);
    expect(ws.list()).toEqual(['src/a.ts']);
    ws.write('src/deep/b.ts', 'b');
    expect(readFileSync(join(root, 'src/deep/b.ts'), 'utf8')).toBe('b');
    expect(ws.read('src/deep/b.ts')).toBe('b');
    expect(() => ws.read('src')).toThrow(/no such file/);
  });

  it('never writes outside the repository through a symlink', () => {
    const outside = tmp();
    const root = tmp();
    symlinkSync(outside, join(root, 'escape'));
    writeFileSync(join(outside, 'target.txt'), 'secret');
    symlinkSync(join(outside, 'target.txt'), join(root, 'link.txt'));
    const ws = Workspace.onDisk(root);
    expect(() => ws.write('escape/pwned.txt', 'x')).toThrow(/outside the repository/);
    expect(() => ws.read('escape/target.txt')).toThrow(/outside the repository/);
    expect(() => ws.write('link.txt', 'x')).toThrow(/outside the repository|symbolic link/);
    expect(readFileSync(join(outside, 'target.txt'), 'utf8')).toBe('secret');
  });

  it('refuses a symlink that stays inside the root', () => {
    const root = tmp();
    writeFileSync(join(root, 'real.txt'), 'r');
    symlinkSync(join(root, 'real.txt'), join(root, 'alias.txt'));
    expect(() => Workspace.onDisk(root).write('alias.txt', 'x')).toThrow(/symbolic link/);
  });
});
