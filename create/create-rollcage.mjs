#!/usr/bin/env node
// `npm create rollcage` (or `npm create rollcage -- --factory`): the same installer as
// `npx rollcage-init`, with the same options. This package only forwards to it.
import { run } from 'rollcage-init/rollcage-init.mjs';

process.exitCode = run(process.argv.slice(2));
