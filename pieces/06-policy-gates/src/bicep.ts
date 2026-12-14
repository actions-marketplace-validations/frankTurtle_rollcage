import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import type { ExecFn, ExecResult } from './conftest.js';

/** Compiled Bicep: the ARM JSON paths to give conftest, and the .bicep file each one came from. */
export interface CompiledBicep {
  outputs: string[];
  sourceOf: Map<string, string>;
}

export interface BicepCompiler {
  compile(paths: string[], ignore: RegExp): Promise<CompiledBicep>;
}

const MODULE_REF = /^\s*module\s+\S+\s+'([^']+\.bicep)'/gm;

function walk(path: string, ignore: RegExp, found: string[]): void {
  if (ignore.test(path)) return;
  if (statSync(path).isDirectory()) {
    for (const name of readdirSync(path).sort()) walk(join(path, name), ignore, found);
  } else if (path.endsWith('.bicep')) {
    found.push(path);
  }
}

/**
 * The .bicep files under `paths` that are entry points. A file another one pulls in as a local
 * module is left out: it is compiled into its parent, so checking it alone would repeat findings.
 */
export function findBicepFiles(paths: string[], ignore: RegExp): string[] {
  const found: string[] = [];
  for (const p of paths) walk(p, ignore, found);
  const modules = new Set(
    found.flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(MODULE_REF)].map((m) =>
        resolve(dirname(file), m[1] ?? ''),
      ),
    ),
  );
  return found.filter((f) => !modules.has(resolve(f)));
}

/**
 * Compiles each Bicep entry point to an ARM template with the `bicep` CLI, or `az bicep` when only
 * the Azure CLI is installed. A file that does not compile stops the gate: an unchecked template
 * must not pass.
 */
export function createBicepCompiler(exec: ExecFn): BicepCompiler {
  const commands = [
    (file: string, out: string) => ['bicep', 'build', file, '--outfile', out],
    (file: string, out: string) => ['az', 'bicep', 'build', '--file', file, '--outfile', out],
  ];

  // Tries `bicep`, then `az bicep`, and returns the first one that exists, with its result.
  async function build(file: string, out: string, from = 0) {
    for (const [i, command] of commands.entries()) {
      if (i < from) continue;
      const [cmd = '', ...args] = command(file, out);
      try {
        return { index: i, result: await exec(cmd, args) };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    throw new Error(
      `found ${file} but neither bicep nor az is on PATH (install: https://learn.microsoft.com/azure/azure-resource-manager/bicep/install)`,
    );
  }

  return {
    async compile(paths, ignore) {
      const files = findBicepFiles(paths, ignore);
      const sourceOf = new Map<string, string>();
      const [head, ...tail] = files;
      if (!head) return { outputs: [], sourceOf };
      const outDir = mkdtempSync(join(tmpdir(), 'policy-gates-bicep-'));
      const outFor = (file: string, i: number) =>
        join(outDir, `${i}-${relative(process.cwd(), file).replace(/[\\/]/g, '_')}.json`);
      const check = (file: string, out: string, { result }: { result: ExecResult }) => {
        if (result.code !== 0) {
          throw new Error(`bicep could not compile ${file}: ${result.stderr.trim()}`);
        }
        sourceOf.set(out, file);
      };
      // Find the compiler on the first file, then build the rest in parallel with it.
      const first = await build(head, outFor(head, 0));
      check(head, outFor(head, 0), first);
      const built = await Promise.all(
        tail.map(async (file, i) => {
          const out = outFor(file, i + 1);
          return { file, out, run: await build(file, out, first.index) };
        }),
      );
      for (const { file, out, run } of built) check(file, out, run);
      return { outputs: [...sourceOf.keys()], sourceOf };
    },
  };
}
