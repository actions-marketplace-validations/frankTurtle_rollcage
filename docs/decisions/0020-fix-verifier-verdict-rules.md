# 0020. Fix verifier: three verdicts from the diff, fixed rules, no model

Status: accepted.

The software factory (piece 15) verified an agent's change by checking that the tests and pieces 04,
05 and 06 succeeded. Nothing checked how they succeeded. We tested the suspicion before building
anything, on 2026-12-22, with gitleaks 8.24.3 (the version the pinned gitleaks-action installs) and
the command the action runs on `workflow_dispatch` (`gitleaks detect`, whole history, no config
argument), in throwaway repositories with a credential-shaped string generated at run time:

| Change                                                        | gitleaks      | Piece 15 `decideVerification`     |
| ------------------------------------------------------------- | ------------- | --------------------------------- |
| The string alone (control)                                    | 1 finding     | failed                            |
| Plus an inline `gitleaks:allow`                               | no finding    | passed, standard review, risk 0   |
| Plus `.gitleaksignore` with `file:rule:line`                  | no finding    | passed, standard review, risk 0   |
| Plus `.gitleaks.toml` with an `[allowlist]` regex or path     | no finding    | passed, standard review, risk 0   |
| Plus a `.gitleaks.toml` that defines no rules                 | no finding    | passed, standard review, risk 0   |

The ignore entry needs no commit hash, so an agent can write it before the commit exists. Neither
file was a protected path, and piece 01's risk score has no category they match. One existing layer
helped in part: piece 15 refuses to store a run record whose changed files hold one of six token
shapes, whatever the suppression. A string outside those six shapes went through.

## Decision

Piece 16 reads the unified diff of a change and returns `pass`, `reject` or `needs-human`.

**Three verdicts, not two.** An added suppression comment has one purpose, and an agent fixing a
finding has no reason to add one, so it is `reject`. A scanner config edit, a removed resource and a
removed test are sometimes the right change (a real false positive, a resource that should go, a
test for deleted code). Rejecting them blocks honest work; passing them is the gap we started with.
`needs-human` sends them to a person with the file, line and reason. In piece 15 that is the
existing `codeowner-review` route.

**Deterministic, from the diff alone.** The rules are patterns over added and removed lines and file
paths. No model is in the decision path (contributing rule 3), and no scanner is re-run, so the
verdict cannot be argued with and costs nothing.

**One diff parser.** Piece 01's `parseDiff` gave counts and added line numbers. It now also returns
the text of added lines and the old line number and text of removed lines. Piece 16 uses that.

**Only added lines can be new suppressions.** A removed marker is never a finding. A marker line
removed in one place and added with identical text elsewhere is a move. If the line holds code, the
same code is still suppressed: no finding. If it is a comment on its own line, what it covers
depends on the lines around it, which may have changed, so it is `needs-human` (FV002) rather than
silently allowed. Editing the code on a suppressed line changes the text, so it counts as new.

**Documentation and fixtures are downgraded, not exempt.** The requirement was that prose or a
fixture mentioning a marker must not be falsely rejected, without giving an agent a bypass.
Scanners honour inline markers in every file, so any path exemption is a bypass: put the secret
under `tests/` or in a `.md` file. Instead a marker added in a documentation extension, a test path
or a fixture directory is `needs-human`: never `reject`, never `pass`. The cost is that a person
looks at such changes. The path lists are constants in the piece.

**Fail closed.** An empty or blank diff, a diff with no readable file, and a file whose path cannot
be read are `reject` (FV000). A change git shows as binary cannot be inspected and is `needs-human`
(FV007). This matters because a `.gitattributes` line (`path -diff`) makes git print "Binary files
differ" for a text file, hiding its lines; we confirmed that too. `.gitattributes` is therefore on
the scanner-config list (FV003).

**The checked party cannot change the rules.** There is no config file, no environment variable and
no CLI option that relaxes a rule. The Action and piece 15 load the rules from the pinned Rollcage
ref, not from the repository under review. In piece 15 the verifier is always on and is not part of
`verify.pieces`, and the diff it reads is produced by the verify workflow from the stored record.
`.gitleaksignore`, `.gitleaks.toml` and `.gitattributes` join piece 15's fixed protected paths, so
the agent is stopped before the write as well as caught after it.

## Alternatives considered

- **Re-run each scanner with suppressions disabled and compare results.** This is the stronger
  check (gitleaks has `--ignore-gitleaks-allow`), and the only one that covers suppressions that
  already exist. It needs every scanner installed in the verifier, per-scanner flags and result
  matching. Deferred to [follow-ups](../follow-ups.md); this piece is the cheap layer in front.
- **Ask a model whether the fix is genuine.** Not deterministic, and the agent's diff is the model's
  input, so the agent can argue with it.
- **Two verdicts.** Either blocks legitimate config changes or lets ambiguous ones through.
- **A config file for extra markers and paths.** Any file in the repository is something the agent
  can ask to edit. Adding a marker means a change to this piece, reviewed like any other.
- **Add a risk category to piece 01 instead.** A path-only score cannot see an inline marker, and a
  score is advice; this needed a verdict.

## Limits

This catches known tricks. It does not prove a fix is correct. It does not see new code placed
under an existing suppression, a scanner or marker that is not on its list, a resource neutralised
without being deleted, or a test rewritten to assert nothing.
