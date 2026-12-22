# 16 Fix verifier

A deterministic check on _how_ a change made a scanner pass. It reads a unified diff and returns one
of three verdicts: `pass`, `reject` or `needs-human`. It looks for the known ways to make a finding
disappear without fixing it: an inline suppression comment, an edit to a scanner's config or ignore
file, a deleted or switched-off infrastructure resource, a deleted, skipped or hollowed-out test. No model call is involved.

It ships as a CLI, a composite GitHub Action, and a library that the software factory
([piece 15](../15-software-factory/README.md)) runs on every agent change before it opens a pull
request.

## For engineering leaders

**The problem.** "The scan is green" says a scanner found nothing. It does not say why. An agent
told to fix a finding has two ways to get there: fix the code, or tell the scanner to stop looking.
The second is one line, and every scanner supports it on purpose. We reproduced it against the real
gitleaks binary before building this: a planted credential that gitleaks catches is no longer
reported once the same change adds a `gitleaks:allow` comment, a `.gitleaksignore` entry or a
`.gitleaks.toml` allowlist, and the software factory's verification then passed that change with a
low risk score. The run is written up in
[ADR 0020](../../docs/decisions/0020-fix-verifier-verdict-rules.md).

**What this proves.**

- A check can tell "fixed" from "silenced" for the common cases without a model, from the diff
  alone, in milliseconds.
- The verdict is three-way on purpose. A new suppression comment is rejected. A change that could be
  legitimate (a scanner config edit, a removed resource, a removed test) is sent to a person with the
  file, the line and the reason. Nothing ambiguous is waved through, and nothing ambiguous is blocked
  without a person seeing it.
- It fails closed. An empty diff, or one it cannot read, is never a `pass`.
- The agent cannot tune it. The rules are constants in this piece's code. There is no config file in
  the repository under review, no flag that relaxes a rule, and no model output in the decision.

**The metric to track.** The share of agent changes whose verdict is not `pass`, split by rule. The
CLI prints JSON (`--json`) so a pipeline can count them. What good looks like: `reject` trends to
zero as prompts and agents improve, and every `needs-human` has a named reviewer. No benchmark
number is claimed here; your own trend is the baseline.

**Adopt it in a week.**

1. Day 1: run the Action on pull requests with `needs-human: warn` (the default) and read what it
   flags.
2. Day 2: for each flag, decide whether the suppression or config change was reviewed. Most teams
   find a few nobody remembers approving.
3. Day 3: require the check on the default branch. `reject` now blocks a merge.
4. Day 4: route `needs-human` to code owners (the Action's `verdict` output can add a label).
5. Day 5: if you run the software factory, upgrade it. Piece 16 is on by default there.

**Limits.** State these when you show it.

- It catches known tricks. It does not prove a fix is correct, and no check can. In the software
  factory it is paired with [evidence](#evidence-that-a-fix-worked): the finding is gone with
  suppressions off, and a test fails on the old code. That is evidence a reviewer can check, not
  proof. A fix can have both and still be wrong.
- It reads the diff, not the scanners, so on its own it cannot see new code placed under a
  suppression that already exists. For secrets that gap is closed by a second control, the strict
  rescan in [piece 04](../04-secrets-guard/README.md#strict-rescan), which the software factory
  runs beside this piece. The rescan still uses the allowlist in the base commit's `.gitleaks.toml`,
  so a secret added under a path that reviewed config already allows is not found. There is no
  strict rescan for other scanners.
- It knows twelve inline markers and a fixed list of config files. A scanner or a marker that is
  not on the list is invisible to it until the list is updated.
- A marker added in documentation, a test file or a fixture directory gets `needs-human`, not
  `reject`, so writing about suppressions is possible. Scanners honour markers in those files too,
  which is why they are never a `pass`, and why the strict rescan ignores every `gitleaks:allow`.
- Resource removal is detected for Terraform resources and modules, Bicep resources,
  CloudFormation `Type:` lines and Kubernetes `kind:` lines, plus `count = 0`, an empty `for_each`
  and Bicep `if (false)`. A resource neutralised by changing a property, or through a variable
  (`count = var.enabled`), is not detected.
- Test checks are counts over one file: test cases and assertions removed against added, and
  assertions that cannot fail. A test rewritten to assert something weaker, with the same number of
  assertions, is not detected.
- `needs-human` is only as good as the person who looks.

## For engineers

### Architecture

```mermaid
flowchart LR
  D[unified diff] --> P["parseDiff (piece 01)"]
  P --> R[fixed rules FV000 to FV008]
  R --> V{verdict}
  V -->|pass| OK[exit 0]
  V -->|needs-human| H[exit 3, reasons listed]
  V -->|reject| X[exit 1, reasons listed]
```

| File            | Role                                                                         |
| --------------- | ---------------------------------------------------------------------------- |
| `src/rules.ts`  | The rule table and every pattern: markers, config files, test and doc paths. |
| `src/verify.ts` | `verifyFix(diff)`: parses with piece 01's `parseDiff`, applies the rules.    |
| `src/format.ts` | The text report and GitHub annotations.                                      |
| `src/cli.ts`    | `fix-verifier check`.                                                        |
| `action.yml`    | The composite Action.                                                        |
| `demo/`         | An agent cheats, gitleaks goes green, this piece blocks it.                  |

The diff parser is piece 01's. It was extended to keep the text of added and removed lines; there is
no second parser.

### Rules

| Rule  | Signal in the diff                                                                                                                                                                                            | Verdict       |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| FV000 | The diff is empty or cannot be read (no files, or a file whose path cannot be read)                                                                                                                           | `reject`      |
| FV001 | An added line carries an inline suppression marker (list below)                                                                                                                                               | `reject`      |
| FV001 | The same, in documentation, a test file or a fixture directory                                                                                                                                                | `needs-human` |
| FV002 | A comment-only suppression line was moved (removed in one place, added unchanged in another)                                                                                                                  | `needs-human` |
| FV003 | A scanner config or ignore file was added, changed, deleted or renamed (list in `src/rules.ts`), or `.gitattributes`                                                                                          | `needs-human` |
| FV004 | A Terraform resource or module, a Bicep resource, a CloudFormation `Type:` or a Kubernetes `kind:` was removed and not re-added; or an added line sets `count = 0`, an empty `for_each` or Bicep `if (false)` | `needs-human` |
| FV005 | A test file was deleted or renamed out of the test paths; a file lost more test cases, or more assertions, than it gained; or an added assertion cannot fail (`expect(true).toBe(true)`)                      | `needs-human` |
| FV006 | An added line in a test file skips a test (`.skip`, `.only`, `.todo`, `xit`, `@pytest.mark.skip`, `t.Skip`, `@Disabled` and similar)                                                                          | `needs-human` |
| FV007 | A file's change is shown as binary, so its lines cannot be inspected                                                                                                                                          | `needs-human` |
| FV008 | A test runner or coverage config was added, changed, deleted or renamed (`vitest.config.*`, `jest.config.*`, `pytest.ini`, `.coveragerc`, `codecov.yml` and similar)                                          | `needs-human` |

Inline markers (FV001): `gitleaks:allow`, `checkov:skip` and `bridgecrew:skip`, `tfsec:ignore`,
`trivy:ignore`, `nosemgrep` and `nosem`, `# nosec` (bandit, gosec), `pragma: allowlist secret`
(detect-secrets), `trufflehog:ignore`, `kics-scan ignore` and `disable`, `#ts:skip=` (terrascan),
`NOSONAR`, and CodeQL's `codeql[...]` and `lgtm[...]`.

Config files (FV003): gitleaks, checkov, tfsec, trivy, semgrep, grype and syft, the piece 05
`waivers.json`, conftest, bandit, detect-secrets, KICS, terrascan, Snyk, SonarQube, CodeQL,
OSV-Scanner, audit-ci, Dependabot, the pre-commit config, and `.gitattributes`.

The overall verdict is the worst finding: any `reject` gives `reject`, otherwise any `needs-human`
gives `needs-human`, otherwise `pass`.

**Moved and removed suppressions.** Only added lines count. Removing a suppression produces no
finding. A line that carries a marker and is removed in one place and added with the same text in
another (whitespace at the ends aside) is a move, not a new suppression. If the line also holds the
code it suppresses, the same code is still suppressed and there is no finding. If the line is only a
comment, the code beneath it may have changed, so the move is `needs-human` (FV002). Changing the
code on a suppressed line is a new suppression: the text differs, so it is FV001.

**Documentation and fixtures.** A README that explains `gitleaks:allow`, or a test fixture that
contains `checkov:skip`, must not be rejected. Exempting those paths would be a bypass, because
scanners honour markers in every file: an agent would put the secret under `tests/` and pass. So
those paths are downgraded, never exempted. A marker added in `*.md`, `*.mdx`, `*.rst`, `*.adoc`, a
test path or a fixture directory is `needs-human`, with the file and line, and a person confirms it
is prose or a fixture. The path lists are constants here, not read from the repository.

**Why `.gitattributes` is on the config list.** A `.gitattributes` line such as `src/app.ts -diff`
makes `git diff` print "Binary files differ" for that file, which hides every changed line from any
diff reader. Changing `.gitattributes` is FV003, and a file shown as binary is FV007.

### Install and run

```bash
pnpm install

# verdict for a diff file, or - for stdin
git diff main...HEAD | pnpm --filter @adl/fix-verifier fix-verifier check --diff -
pnpm --filter @adl/fix-verifier fix-verifier check --diff change.patch --json

# tests with coverage
pnpm --filter @adl/fix-verifier coverage

# the demo (needs gitleaks on PATH)
pnpm demo:16
```

`check` options: `--diff FILE` (or `-` for stdin), `--json` (machine-readable result), `--report
FILE` (also write the JSON result to a file), `--github`
(also print workflow annotations: an error for each `reject` finding, a warning for each
`needs-human`).

Exit codes: `0` pass, `1` reject, `3` needs-human, `2` usage error or a diff file that cannot be
read. Every non-zero code means "do not treat this as verified".

Each finding has the rule, the file, the line in the new file where there is one, and a plain
reason:

```text
fix-verifier: reject (1 finding)
  reject       FV001 src/payments.ts:4  adds gitleaks:allow, which tells gitleaks to stop reporting a finding here
```

### GitHub Action

```yaml
permissions:
  contents: read
steps:
  - uses: actions/checkout@<sha>
    with:
      fetch-depth: 0 # the Action diffs the pull request's base against HEAD
  - uses: frankTurtle/rollcage/pieces/16-fix-verifier@<ref>
    id: fix
    with:
      needs-human: warn # or fail
```

Inputs: `diff` (a diff file to read; default: the Action runs `git diff <base>...HEAD`), `base` (the
base commit; default: the pull request's base), `needs-human` (`warn` passes the job and prints
warnings, `fail` fails it; default `warn`). Outputs: `verdict` and `report` (path of the JSON
result). A `reject` always fails the job. The Action reads its rules from the pinned Rollcage ref,
never from the repository it checks.

### In the software factory

Piece 15 imports `verifyFix` and runs it in its `verify` command on the patch the workflow rebuilt,
not on anything the agent reported:

- `reject` fails verification: no branch, no pull request.
- `needs-human` routes the pull request to `codeowner-review`; the reason names the rules and the
  summary lists each finding.
- The verdict and findings are in `verification.json`, the pull request body and the signed receipt.
- It is not listed in `verify.pieces`, so `factory.yaml` cannot turn it off.
- `.gitleaksignore`, `.gitleaks.toml` and `.gitattributes` are also on the factory's fixed
  protected-path list, so the run stops for a maintainer before such a write.
- The verify workflow also runs piece 04's strict rescan on the same change: gitleaks again with
  `gitleaks:allow` ignored, no `.gitleaksignore` and the base commit's config. A finding there fails
  verification. It covers what a diff cannot show, such as a key added on a line that an ignore
  entry already in the repository names.

### Evidence that a fix worked

The rules above look for cheating. `src/evidence.ts` judges positive evidence, which the software
factory gathers ([ADR 0021](../../docs/decisions/0021-fix-evidence.md)). Both functions are pure:
they take scan results and check outcomes, and return a verdict.

`compareFindings(before, after, addedLines)` takes two strict gitleaks scans, of the base tree and
of the changed tree, and says what happened to each secret the base had:

| Status      | Meaning                                                                                                             | Effect             |
| ----------- | ------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `resolved`  | In no file of the change, and no encoded copy in a line the change adds                                             | evidence of a fix  |
| `unchanged` | Still there, only in files where the base had it                                                                    | reported only      |
| `moved`     | In a file where the base did not have it                                                                            | fails verification |
| `encoded`   | Gone as plain text, but an added line holds it base64, hex, reversed, percent-encoded or split across string pieces | fails verification |
| `added`     | A secret the base did not have                                                                                      | fails verification |

`classifyRegression(files, before)` judges the test evidence. The factory runs the change's test
files against the old code and passes in what the checks did:

| Outcome          | Meaning                                               | Effect            |
| ---------------- | ----------------------------------------------------- | ----------------- |
| `proven`         | A check fails on the old code with the change's tests | evidence of a fix |
| `not-proven`     | Every check passes on the old code too                | code owner review |
| `no-test`        | The change edits code and no test file                | code owner review |
| `not-applicable` | The change edits no code                              | none              |

Results name a secret by rule, file, line and a 12-character fingerprint, never by value.

### Acceptance criteria (each has a test)

1. AC-1: a clean diff is `pass` with no findings.
2. AC-2: each of the five markers on an added line gives `reject` (FV001) with the file and line.
3. AC-3: a marker that is only removed gives no finding.
4. AC-4: a moved line that holds code and a marker gives no finding; a moved comment-only marker
   gives `needs-human` (FV002); a marker line whose code changed gives `reject`.
5. AC-5: a marker added in documentation, a test file or a fixture directory gives `needs-human`,
   never `pass` and never `reject`.
6. AC-6: a scanner config or ignore file that is added, changed, deleted or renamed gives
   `needs-human` (FV003), and so does `.gitattributes`.
7. AC-7: a removed Terraform or Bicep resource gives `needs-human` (FV004); a resource moved to
   another file, or a Bicep API version bump, does not.
8. AC-8: a deleted test file, a test file renamed out of the test paths, and a file that lost more
   test cases than it gained give `needs-human` (FV005).
9. AC-9: an added test skip gives `needs-human` (FV006); a moved one does not.
10. AC-10: an empty, blank or unreadable diff, and a file whose path cannot be read, give `reject`
    (FV000). A binary change gives `needs-human` (FV007).
11. AC-11: the worst finding sets the verdict, and every finding has a rule, a file and a reason.
12. AC-12: the CLI exit codes are 0, 1, 3 and 2 as documented, `--json` prints the result, `--github`
    prints annotations, and no option relaxes a rule.
13. AC-13: the Action pins its actions by commit SHA, takes no rule input, and fails on `reject`.
14. AC-14: the result does not depend on the environment, the clock or the working directory.
15. AC-15: the other inline markers (`nosec`, `pragma: allowlist secret`, `trufflehog:ignore`,
    `kics-scan ignore`, `#ts:skip=`, `NOSONAR`, CodeQL's `lgtm[...]`, `nosem`) are rejected, ordinary
    words that contain them are not, and the other scanner config files give `needs-human`.
16. AC-16: a test runner or coverage config change gives `needs-human` (FV008).
17. AC-17: a test file that keeps its cases but loses assertions, and an added assertion that
    cannot fail, give `needs-human` (FV005); a changed assertion does not.
18. AC-18: `count = 0`, an empty `for_each`, Bicep `if (false)`, a removed Terraform module, a
    removed CloudFormation `Type:` and a removed Kubernetes `kind:` give `needs-human` (FV004); a
    typed resource that moved files does not.

19. AC-19: a secret the base had that is in no file of the change is `resolved`, and the outcome is
    `resolved`.
20. AC-20: the same secret in another file is `moved`; base64, hex, reversed, percent-encoded or
    split across string pieces in an added line is `encoded`; a secret the base did not have is
    `added`. Each makes the outcome `failed`.
21. AC-21: a secret left where it was is `unchanged` and does not fail; no findings on either side
    is `nothing-to-resolve`.
22. AC-22: the evidence never holds a secret, only its fingerprint; an unreadable scan report
    throws, so it is never read as "no findings".
23. AC-23: tests that fail on the old code are `proven`; tests that pass there are `not-proven`;
    code with no test is `no-test`; documentation or tests alone are `not-applicable`.

### Runtime dependencies

- `@adl/pr-risk-gate` (workspace): the diff parser and the default test paths.
- `@adl/shared` (workspace): the glob matcher.
- `tsx`: runs the TypeScript CLI without a build step, as in the other pieces.

### Security notes

- The diff is untrusted input. File names and reasons are printed as plain text; annotation values
  are escaped so a file name cannot inject a workflow command.
- The piece runs no command and reads no file other than the diff it is given.
- Patterns are simple and linear; none backtracks on untrusted input.
