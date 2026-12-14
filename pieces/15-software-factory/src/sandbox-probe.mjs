// Run by `software-factory sandbox-check` as a check, through the same runner the agent's checks
// use. It plays a hostile test: it looks for the model key in every process environment it can read
// (/proc/<pid>/environ), tries the key file, tries sudo, and tries to reach the given hosts. It gets
// only the key's sha256, never the key. Prints one JSON object. Node built-ins only.
/* global fetch, AbortSignal */
//
//   node sandbox-probe.mjs <sha256 of key> <key file or ""> [host ...]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

const [keyHash = '', keyFile = '', ...hosts] = process.argv.slice(2);
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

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
    if (eq > 0 && sha256(entry.slice(eq + 1)) === keyHash) {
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
