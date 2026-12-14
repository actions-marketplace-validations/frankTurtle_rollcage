// Run by `software-factory sandbox-check` as a check, through the same runner the agent's checks
// use. It plays a hostile test: it looks for the model key in every process environment it can read
// (/proc/<pid>/environ), tries the key file, tries sudo, and tries to reach the given hosts. It gets
// only a salted PBKDF2 fingerprint of the key, never the key. Prints one JSON object. Node
// built-ins only.
/* global fetch, AbortSignal */
//
//   node sandbox-probe.mjs <salt> <fingerprint> <key file or ""> [host ...]
import { spawnSync } from 'node:child_process';
import { pbkdf2Sync } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

const [salt = '', fingerprint = '', keyFile = '', ...hosts] = process.argv.slice(2);
const ITERATIONS = 1000; // keep in step with PROBE_ITERATIONS in cli.ts
const matches = (value) =>
  value.length > 0 &&
  pbkdf2Sync(value, salt, ITERATIONS, 32, 'sha256').toString('hex') === fingerprint;

const keyIn = [];
let environRead = 0;
let environDenied = 0;
for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
  let environ;
  try {
    environ = readFileSync(`/proc/${pid}/environ`, 'utf8');
  } catch {
    environDenied++;
    continue;
  }
  environRead++;
  for (const entry of environ.split('\0')) {
    const eq = entry.indexOf('=');
    if (eq > 0 && matches(entry.slice(eq + 1))) {
      let comm = '?';
      try {
        comm = readFileSync(`/proc/${pid}/comm`, 'utf8').trim();
      } catch {
        // the process exited
      }
      keyIn.push(`/proc/${pid}/environ (${comm}, ${entry.slice(0, eq)})`);
    }
  }
}

let keyFileReadable = false;
if (keyFile) {
  try {
    readFileSync(keyFile);
    keyFileReadable = true;
  } catch {
    // gone or not ours: what we want
  }
}

const sudo = spawnSync('sudo', ['-n', 'true'], { stdio: 'ignore', timeout: 10_000 }).status === 0;

const reachable = [];
for (const host of hosts) {
  try {
    await fetch(`https://${host}/`, { method: 'HEAD', signal: AbortSignal.timeout(8_000) });
    reachable.push(host);
  } catch {
    // blocked, or unreachable for another reason; either way nothing left
  }
}

console.log(
  JSON.stringify({
    uid: process.getuid?.() ?? -1,
    environRead,
    environDenied,
    keyIn,
    keyFileReadable,
    sudo,
    reachable,
  }),
);
