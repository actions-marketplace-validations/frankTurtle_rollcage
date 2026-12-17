// Bundles the hook into one file that can be copied into any repo's .claude/hooks/.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// The release version (release-prep bumps it), shown by the SessionStart "guard loaded" message.
const { version } = JSON.parse(
  readFileSync(fileURLToPath(import.meta.resolve('../../../init/package.json')), 'utf8'),
);

await build({
  entryPoints: ['src/bin.ts'],
  outfile: 'dist/agent-policy-hook.mjs',
  bundle: true,
  minify: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  define: { __ROLLCAGE_VERSION__: JSON.stringify(version) },
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
console.log('wrote dist/agent-policy-hook.mjs');
