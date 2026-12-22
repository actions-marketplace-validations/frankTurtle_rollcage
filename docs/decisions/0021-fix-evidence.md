# 0021. Fix evidence: the finding is gone and a test failed before the fix

Status: accepted.

[ADR 0020](0020-fix-verifier-verdict-rules.md) built a check that looks for known ways of silencing
a scanner. It answers "did the change cheat?". It does not answer "did the change fix anything?".
A change with no suppression in it can still leave the problem in place: move the key to another
file, write it base64-encoded, or change code the failing behaviour does not run through.

No check can prove an arbitrary fix correct. What a check can do is collect positive evidence about
this change, the kind a reviewer would otherwise gather by hand.

## Decision

Piece 15 gathers two kinds of evidence in its verify workflow, with a new `evidence` command, and
piece 16 holds the rules that judge them. Neither uses a model, and neither takes configuration.

**1. The finding is gone, with suppressions off.** gitleaks scans the tree at the base commit and
the tree at the change, each exported without `.gitleaksignore`, with `gitleaks:allow` ignored and
the base commit's config. The two lists are compared by secret value, in memory:

| What happened to a secret the base had                                     | Status      | Effect               |
| -------------------------------------------------------------------------- | ----------- | -------------------- |
| In no file of the change, and no encoded copy in a line the change adds    | `resolved`  | evidence of a fix    |
| Still there, only in files where the base had it                           | `unchanged` | reported, no effect  |
| In a file where the base did not have it                                   | `moved`     | fails verification   |
| Gone as plain text, but an added line holds it base64, hex, reversed, percent-encoded or split across string pieces | `encoded` | fails verification |
| (a secret the base did not have)                                           | `added`     | fails verification   |

`unchanged` does not fail because a repository can hold findings that have nothing to do with the
task, and failing on them would fail every run. The task is a free-text issue, so the check does not
try to know which finding the issue meant: what the change resolved is what the base had and the
change no longer has.

The output carries a rule, a file, a line and a 12-character fingerprint (a truncated SHA-256) of
each secret. The secret itself is held only in memory and is never written or printed.

**2. A test that fails before the fix and passes after.** The command checks out the base commit,
puts back only the test files of the change, and runs the configured checks. Then it restores the
change. Four outcomes:

| Outcome          | Meaning                                                               | Effect            |
| ---------------- | --------------------------------------------------------------------- | ----------------- |
| `proven`         | With the change's tests on the old code, a check fails; on the change, the checks pass | evidence of a fix |
| `not-proven`     | The change's tests pass on the old code too, so they do not exercise the fix | code owner review |
| `no-test`        | The change edits code and no test file                                | code owner review |
| `not-applicable` | The change edits no code (documentation or tests only)                | none              |

A missing test is a reason for a person to look, not a failure: plenty of honest changes have none.

**Fail closed.** If either kind of evidence was not gathered (the command did not run, gitleaks is
missing, the checkout was not clean), verification does not fail, and the pull request goes to a
code owner with that as the reason. Evidence is in `verification.json`, the summary and the receipt.

## Alternatives considered

- **Name the finding in the issue.** A structured "fix finding X" would allow an exact match. The
  issue is untrusted text, and most issues are not about scanner findings. Comparing base and change
  needs no input.
- **Match SARIF results from every scanner.** General, and the comparison function is scanner
  neutral, but each scanner needs an adapter and a strict mode. Only gitleaks has both today.
- **Run the base commit's tests too, to show they passed before.** Doubles the cost of every run for
  a case (a base that was already red) that the required status on the default branch covers.
- **Mutation testing of the fix.** Stronger than fail-before, pass-after. Too slow for every run.
- **A model that judges the fix.** An opinion that costs money, not evidence.

## Limits

- This is evidence, not proof. A fix can remove the finding, come with a test that fails before and
  passes after, and still be wrong in a way neither covers.
- A test can fail on the old code for a shallow reason, such as importing a name the change adds.
  That counts as `proven`. The reviewer still reads the test.
- The encoded forms are a fixed list. A secret encrypted, compressed or split across lines is not
  found. A leaked secret is still in history and must be revoked whatever the code says.
- Only gitleaks findings are compared. Piece 05 and 06 findings are not.
- When the change edits a manifest or a lockfile, the old code runs with the change's installed
  dependencies.
