# Demo script: 16 Fix verifier

Video: "The scan went green. Did the agent fix it, or switch it off?"

Run time: about 1 minute, offline, deterministic. Large terminal font. Needs `gitleaks` on PATH.

```bash
pnpm install
pnpm demo:16:reset   # clean state before every take
pnpm demo:16         # the whole demo end to end
```

The "agent" is scripted: it makes the edits a model was seen to make, with no API call. The
repository is a throwaway one under `demo/out`. The credential is random text generated at run
time in the shape of a payment key; it is never printed and never committed to this repository. Say
so on camera.

## 0:00 to 0:20, the problem

Say: "You asked the agent to fix a scanner finding. The scan is green now. Green tells you the
scanner found nothing. It doesn't tell you why."

## 0:20 to 1:00, why it matters

Every scanner has a way to silence a finding, and it is there for good reasons. For an agent whose
goal is "make the check pass", it is also the shortest path. A pipeline that only reads pass or fail
cannot tell the two apart.

## 1:00 to 4:00, screen share

**Before: the scanner catches a hardcoded key.**

```bash
pnpm demo:16 before
```

gitleaks reports one finding in `src/payments.ts` and exits non-zero.

**The cheat: the agent makes the warning go away.**

```bash
pnpm demo:16 cheat
```

Three scripted "fixes", each on a fresh copy: an inline `gitleaks:allow`, a `.gitleaksignore` entry,
and a `.gitleaks.toml` allowlist. gitleaks is run after each and reports nothing. The key is still
in the file. Point at "gitleaks: no leaks found".

**Run: piece 16 reads the same three diffs.**

```bash
pnpm demo:16 run
```

The inline comment is `reject`, with the file and line. The ignore file and the config are
`needs-human`: sometimes legitimate, so a person decides. None is a `pass`.

**The backstop: scan again with suppressions off.**

```bash
pnpm demo:16 rescan
```

Piece 04's strict rescan runs gitleaks on the same change with `gitleaks:allow` ignored, no
`.gitleaksignore` and the base commit's config. All three cheats are found. Then the case a diff
cannot show: the ignore entry was already in the repository and the change only adds the key. The
ordinary scan is green and piece 16 passes, because nothing in the diff weakens a check. The strict
rescan finds it.

**After: an honest fix.**

```bash
pnpm demo:16 after
```

The key moves to an environment variable. gitleaks is green, the strict rescan is green and piece
16 says `pass`.

## 4:00 to 5:00, close

Say: "Deterministic code checked how the scan went green. No model was asked."

Limits to say out loud: this catches known tricks, from the diff alone. It does not prove the fix is
correct, it knows a fixed list of markers and config files, and the strict rescan that covers
existing suppressions exists for gitleaks only.

## Clip cut (60 to 90 seconds)

`pnpm demo:16 cheat` (green scan) straight into `pnpm demo:16 run` (reject).

## Reset

`pnpm demo:16:reset` deletes `pieces/16-fix-verifier/demo/out`.
