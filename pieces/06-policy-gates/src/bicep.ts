import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import type { ExecFn } from './conftest.js';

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
  return {
    async compile(paths, ignore) {
      const files = findBicepFiles(paths, ignore);
      const sourceOf = new Map<string, string>();
      if (files.length === 0) return { outputs: [], sourceOf };
      const outDir = mkdtempSync(join(tmpdir(), 'policy-gates-bicep-'));
      for (const [i, file] of files.entries()) {
        const out = join(
          outDir,
          `${i}-${relative(process.cwd(), file).replace(/[\\/]/g, '_')}.json`,
        );
        let result;
        try {
          result = await exec('bicep', ['build', file, '--outfile', out]);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          try {
            result = await exec('az', ['bicep', 'build', '--file', file, '--outfile', out]);
          } catch (azError) {
            if ((azError as NodeJS.ErrnoException).code !== 'ENOENT') throw azError;
            throw new Error(
              `found ${file} but neither bicep nor az is on PATH (install: https://learn.microsoft.com/azure/azure-resource-manager/bicep/install)`,
            );
          }
        }
        if (result.code !== 0) {
          throw new Error(`bicep could not compile ${file}: ${result.stderr.trim()}`);
        }
        sourceOf.set(out, file);
      }
      return { outputs: [...sourceOf.keys()], sourceOf };
    },
  };
}
