import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { unifiedDiff } from '@adl/shared';

/** Where the files live: a map in tests and the demo, the checked-out repository in a real run. */
export interface FileStore {
  read(path: string): string | undefined;
  list(): string[];
  write(path: string, content: string): void;
}

const MAX_LIST = 5_000;

/**
 * The repository the agent works in. Every path is checked before use: relative, no `..`, no
 * empty segments, never inside `.git`. The disk store also refuses any path that resolves outside
 * the root through a symlink, so a write cannot leave the repository.
 */
export class Workspace {
  /** Path to content before the run touched it; undefined means the file did not exist. */
  private readonly originals = new Map<string, string | undefined>();

  constructor(private readonly store: FileStore) {}

  static inMemory(files: Record<string, string>): Workspace {
    return new Workspace(new MemoryStore(files));
  }

  static onDisk(root: string): Workspace {
    return new Workspace(new DiskStore(root));
  }

  static checkPath(path: string): string {
    const parts = path.split('/');
    if (
      !path ||
      path.startsWith('/') ||
      path.includes('\\') ||
      path.includes('\0') ||
      parts.includes('..') ||
      parts.includes('.') ||
      parts.includes('') ||
      parts[0] === '.git'
    ) {
      throw new Error(
        `path "${path}" must be relative to the repository root, without "..", "." or empty segments, and outside .git`,
      );
    }
    return path;
  }

  read(path: string): string {
    const content = this.store.read(Workspace.checkPath(path));
    if (content === undefined)
      throw new Error(`no such file: ${path}. Use list_files to see what exists.`);
    return content;
  }

  list(): string[] {
    return this.store.list().sort();
  }

  search(query: string): string[] {
    if (!query) throw new Error('query must not be empty');
    return this.list().filter((p) => this.store.read(p)?.includes(query));
  }

  write(path: string, content: string): void {
    Workspace.checkPath(path);
    if (!this.originals.has(path)) this.originals.set(path, this.store.read(path));
    this.store.write(path, content);
  }

  /** Every file changed in this run, with its current content. Files written back unchanged are left out. */
  changes(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const path of [...this.originals.keys()].sort()) {
      const now = this.store.read(path) as string;
      if (now !== this.originals.get(path)) out[path] = now;
    }
    return out;
  }

  /** Unified diff of every change, in the form `git apply` accepts. */
  diff(): string {
    return Object.entries(this.changes())
      .map(([path, now]) => unifiedDiff(path, this.originals.get(path), now))
      .join('');
  }

  /** Write a recorded set of changes back, for example when a suspended run resumes on a fresh runner. */
  apply(changes: Record<string, string>): void {
    for (const [path, content] of Object.entries(changes)) this.write(path, content);
  }
}

export class MemoryStore implements FileStore {
  private readonly files: Map<string, string>;
  constructor(files: Record<string, string>) {
    this.files = new Map(Object.entries(files));
  }
  read(path: string): string | undefined {
    return this.files.get(path);
  }
  list(): string[] {
    return [...this.files.keys()];
  }
  write(path: string, content: string): void {
    this.files.set(path, content);
  }
}

const SKIP = new Set(['.git', 'node_modules']);

export class DiskStore implements FileStore {
  private readonly root: string;

  constructor(root: string) {
    this.root = realpathSync(root);
  }

  /** The absolute path, after proving that it and its nearest existing parent stay inside the root. */
  private resolve(path: string): string {
    const full = join(this.root, path);
    let probe = full;
    while (!existsSync(probe)) probe = dirname(probe);
    const real = realpathSync(probe);
    if (real !== this.root && !real.startsWith(this.root + sep)) {
      throw new Error(`path "${path}" resolves outside the repository`);
    }
    if (lstatSync(full, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`path "${path}" is a symbolic link; the factory does not follow links`);
    }
    return full;
  }

  read(path: string): string | undefined {
    const full = this.resolve(path);
    return lstatSync(full, { throwIfNoEntry: false })?.isFile()
      ? readFileSync(full, 'utf8')
      : undefined;
  }

  list(): string[] {
    const out: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (out.length >= MAX_LIST) return;
        if (SKIP.has(entry.name)) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) out.push(relative(this.root, full).split(sep).join('/'));
      }
    };
    walk(this.root);
    return out;
  }

  write(path: string, content: string): void {
    const full = this.resolve(path);
    mkdirSync(dirname(full), { recursive: true });
    this.resolve(path);
    writeFileSync(full, content);
  }
}
