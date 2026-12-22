# 15 Software factory

A labeled GitHub issue goes in; a draft pull request comes out, checked by Rollcage's own gates and
carrying a signed record of everything the agent did. The agent loop runs on
[Escapement](https://github.com/frankTurtle/escapement) 0.4.0. Rollcage supplies the guardrails
around the run: who may start it, what it may touch, where it may connect, who checks its work, and
the receipt.

Status: run live on 2026-12-06 in [rollcage-example](https://github.com/frankTurtle/rollcage-example)
against the Anthropic API, from this branch's workflows:

- [Issue #35](https://github.com/frankTurtle/rollcage-example/issues/35) became draft PR
  [#36](https://github.com/frankTurtle/rollcage-example/pull/36): a two-line fix plus tests,
  verification passed, scored low risk, signed receipt attached.
- [Issue #37](https://github.com/frankTurtle/rollcage-example/issues/37) asked for a change to
  `package.json`, a protected path. The run suspended, resumed when a maintainer added
  `factory:approve`, and opened draft PR [#38](https://github.com/frankTurtle/rollcage-example/pull/38)
  labeled for code-owner review.
- The first runs ([#30](https://github.com/frankTurtle/rollcage-example/issues/30)) found three
  workflow bugs and one missing repository setting, all fixed or documented below.

- [Issue #39](https://github.com/frankTurtle/rollcage-example/issues/39) asked for a test that
  fails. The agent wrote it and said the checks fail; independent verification failed the tests
  step, and no branch or pull request was created.
- [Issue #40](https://github.com/frankTurtle/rollcage-example/issues/40) suspended on
  `package.json`; the maintainer added `factory:decline`, the run recorded the decision, changed no
  file and opened no pull request.
- [Issue #45](https://github.com/frankTurtle/rollcage-example/issues/45) ran with
  `budgets.maxToolCalls: 2` and halted on the tool-call budget after two reads.
- One run halted on a single API 500; transient API failures (408, 429, 5xx, dropped connections)
  are now retried with backoff.

## For engineering leaders

**The problem.** Coding agents can now turn an issue into a pull request. Without controls, the
agent decides what to change, grades its own work, holds a write token, and leaves a chat transcript
as the only record. A sentence planted in an issue can steer it.

**What this proves.**

- Only someone with write access can start a run, by labeling an issue. The workflow checks the
  labeler, not the issue author, and a bot can never start or approve one.
- The issue text reaches the agent as quoted, untrusted data. Instructions in it cannot change the
  agent's tools, budget, protected paths or target branch. The tests plant one and it fails.
- The agent job holds no write token and no secret but the model key, and that key is in no
  process environment. The checks the agent runs (code it may have written) run as a separate
  unprivileged user that cannot read the key, the agent's memory or its parents' environments,
  cannot use sudo and has no network but loopback. The job's other outbound traffic is blocked
  except an allowlist (the model API, GitHub, the install's npm registry, GitHub's result storage).
- The run record is uploaded as an artifact only after the factory checks it holds neither the
  model key (plain, hex or base64) nor a credential-shaped string in a changed file.
- Hard caps on steps, tool calls, tokens and wall-clock time, enforced by Escapement's reducer.
- A change to workflows, policy, the factory config, dependency manifests or infrastructure stops the
  run until a maintainer labels `factory:approve` or `factory:decline`. The decision and its author
  go into the ledger.
- A separate workflow, under its own identity, rebuilds the change and runs the tests and pieces
  04, 05 and 06. Piece 01 scores the risk and routes high-risk changes to a code owner. The agent's
  claims count for nothing. Any failure means no branch and no pull request.
- The secrets scan runs twice. The second run is piece 04's
  [strict rescan](../04-secrets-guard/README.md#strict-rescan): only the commits of the change, with
  `gitleaks:allow` ignored, no `.gitleaksignore`, and the base commit's config. A secret hidden by a
  suppression, new or already in the repository, fails verification.
- Green checks are not enough. [Piece 16](../16-fix-verifier/README.md) reads the same patch for
  signs that a check was silenced, not satisfied. A new suppression comment such as
  `gitleaks:allow` fails verification even when every scan is green. A scanner config change, a
  removed Terraform or Bicep resource, or a removed or skipped test sends the pull request to a code
  owner with the reason. It is always on; `factory.yaml` cannot disable or tune it.
- No cheating is not the same as a fix, so verification also gathers evidence
  ([ADR 0021](../../docs/decisions/0021-fix-evidence.md)). It scans the base commit and the change
  with suppressions off and compares them: a secret the base had must be gone, and one that was
  moved to another file, or written base64, hex, reversed or in pieces, fails verification. And it
  runs the change's test files against the old code: they should fail there. Tests that pass on the
  old code, or code changed with no test, send the pull request to a code owner. So does evidence
  that could not be gathered.
- The receipt binds the patch to the run ledger (which replays exactly), the verification results
  and the SBOM digest. It is signed keyless with GitHub artifact attestations (Sigstore), the same
  mechanism as piece 10.
- The factory cannot approve or merge its own pull request: it opens a draft, and branch protection
  plus a person decide.
- `FACTORY_ENABLED` is the kill switch. Anything other than `true` stops every run.

**The metrics.**

| Metric | How this piece measures it | What "good" looks like |
| --- | --- | --- |
| Factory PRs with a verifiable receipt | Share of factory draft PRs whose attestation verifies and whose ledger replays (`check-receipt`). | Every one. A gap is a broken control. |
| Runs stopped by a control | Halted and suspended runs by reason: budget, protected path, failed verification. | Your own trend. A sudden drop to zero can mean a control was weakened. |

**Adopt it in a week.**

1. Day 1: `npx rollcage-init --factory` on a branch. Read `factory.yaml` and the two workflows.
2. Day 2: add the model key secret and the labels; allow GitHub Actions to create pull requests
   (Settings > Actions > General > Workflow permissions); set branch protection to require the
   `software-factory/verify` status and a code owner review.
3. Day 3: set `FACTORY_ENABLED=true`. Label one small, well-described issue `factory:ready`.
4. Day 4: read the run's ledger summary and the verification results on the draft PR, and verify
   the receipt with `gh attestation verify`.
5. Day 5: tune budgets and protected paths from what you saw. Keep the kill switch where on-call
   can reach it.

**Limits.**

- One agent per run, no parallel agents (an Escapement non-goal). Piece 13 stays a demonstration.
- The sandbox is a GitHub-hosted runner with harden-runner's egress block and a separate Linux user
  for the checks, not a microVM. Code the agent writes runs during its checks, without secrets and
  without open network, on a runner that is thrown away. What is left is under "Sandbox and the
  model key" below.
- `GITHUB_TOKEN` cannot push changes under `.github/workflows/`, so an approved workflow change fails
  at the push step. A dedicated GitHub App would lift that; it is not in v1.
- `GITHUB_TOKEN` can open pull requests only when the repository setting "Allow GitHub Actions to
  create and approve pull requests" is on, and GitHub ties approving to the same setting. The
  factory never approves; require a code owner review so a workflow approval cannot merge anything.
- Pull requests opened with `GITHUB_TOKEN` do not start other workflows. The factory's own status,
  `software-factory/verify`, stands in until a person pushes to or reopens the PR.
- Gitleaks (piece 04) on a `workflow_dispatch` scans the full history of the checkout, so a secret
  already in history fails every factory run until it is handled.
- Escapement's approval gate is per tool, not per path, so protected writes go through a separate
  tool (`write_protected_file`) that `write_file` points the model to.
- Replay proves the recorded run reproduces. It does not prove the change is right.
- Fix evidence is evidence, not proof. A fix can remove the finding and come with a test that fails
  on the old code, and still be wrong. A test can fail on the old code for a shallow reason, such as
  importing a name the change adds. The encoded forms searched for are a fixed list, only gitleaks
  findings are compared, and a leaked key is still in history and has to be revoked.
- Piece 16 catches known ways to silence a check, from the diff alone, and the strict rescan covers
  suppressed secrets. Neither proves a fix is correct, and there is no strict rescan for the SBOM
  or policy scanners. The limits are in the [piece 16 README](../16-fix-verifier/README.md).

## For engineers

### How a run flows

```mermaid
flowchart LR
  L[label factory:ready] --> I{intake: kill switch, labeler has write}
  I -->|no| X[nothing runs]
  I -->|yes| R[agent job: read-only token, egress blocked, model key only]
  R -->|budget hit or error| H[halted: comment with the ledger summary]
  R -->|protected path| S[suspended: comment with digest]
  S -->|factory:approve / decline| R
  R -->|completed| V[verify workflow: tests, 04 twice, 05, 06, fix evidence, 01 risk, 16 fix verifier]
  V -->|any failure, a piece 16 reject, or a secret moved or encoded| F[no branch, no PR, comment]
  V -->|all passed| P[push factory/N, draft PR, signed receipt, status]
```

### The pieces of the piece

| File | What it does |
| --- | --- |
| `src/config.ts` | `factory.yaml` schema (zod), the fixed protected paths, budgets for Escapement. `factory.schema.json` is generated from it. |
| `src/intake.ts` | Kill switch, labeler permission, bots refused; wraps the issue as untrusted data. |
| `src/workspace.ts` | The repository the agent sees: path checks, no `.git`, no symlinks, nothing outside the root. |
| `src/tools.ts` | Least-privilege tools: read, list, search, diff, write, run checks. No shell, network, git or delete. `write_protected_file` has `requiresApproval`. |
| `src/provider.ts` | The Claude adapter: Escapement's `textProvider` over the shared fetch-based Anthropic client (ADR 0002). |
| `src/egress.ts` | The in-process egress allowlist for the model client. |
| `src/secrets.ts` | Reads the model key from a private file and deletes it; refuses a record that leaks the key or a credential. |
| `scripts/isolate-checks.sh` | Creates the unprivileged check user and gives it the checkout (`command: isolate`). |
| `src/sandbox-probe.mjs` | A hostile check for `sandbox-check`: looks for the key everywhere a check could. |
| `src/factory.ts` | `runFactory` and `resumeFactory`: one Escapement run per issue, a record per outcome. |
| `src/verify.ts` | The verdict from the step results, with piece 01's deterministic risk score and piece 16's verdict on the patch. |
| `src/receipt.ts` | The in-toto predicate, and `checkReceipt` for what was signed. |
| `src/cli.ts` | The commands the workflows call. |
| `templates/` | The two workflows `rollcage-init --factory` writes. |

| Escapement feature | How the factory uses it |
| --- | --- |
| Budgets in the reducer | `factory.yaml` budgets become `maxSteps`, `maxToolCalls`, `maxTotalTokens`, `maxWallClockMs`. |
| `readOnly`, `requiresApproval` | Read tools are read-only; `write_protected_file` suspends the run. |
| `resume(ledger, { decision })` | A label decides; the run resumes on a fresh runner from the stored record, after a digest check. |
| Ledger and `replay` | The ledger digest is signed in the receipt; `checkReceipt` replays it. |
| Eval harness | `evals/`: six recorded trajectories gated against `evals/baseline.json` in CI. |

### Config

`factory.yaml` at the repository root, validated against `factory.schema.json`. See
`examples/factory.yaml`. Missing or invalid config halts the run with no ledger and the reason.
`approval.requiredFor` adds to the fixed list (`.github/**`, `factory.yaml`, `.rollcage.json`,
`.claude/**`, `policy/**`, `risk-gate.yml`, `.gitleaks.toml`, `.gitleaksignore`, `.gitattributes`);
it cannot remove from it. The last three are there because they decide what the secrets scan
reports and what a diff shows.

`model.provider` is `anthropic` (default) or `openai` for any OpenAI-compatible endpoint. With
`openai`, `model.name` is required and `model.baseUrl` (https) sets the endpoint; its host must
be in `sandbox.egressAllow` or the config is rejected. See [docs/models.md](../../docs/models.md).

### Commands

```bash
pnpm --filter @adl/software-factory factory validate --config factory.yaml
pnpm --filter @adl/software-factory factory schema
pnpm demo:15            # offline: a fix, a planted instruction, a dependency, a runaway agent
pnpm demo:15 evidence   # three "fixes" for a hardcoded key, and what the evidence says of each
pnpm --filter @adl/software-factory eval:gate
```

The workflows call the same CLI through `action.yml` (`command: intake | isolate | run | resume |
apply | checks | evidence | verify | receipt | summary | sandbox-check`).

### Sandbox and the model key

The threat: a planted instruction in an issue gets the agent to change a test or a script so that
the checks, which run code from the repository, send the model key somewhere. The agent job defends
in three layers.

1. **The key is in no process environment.** A step before the agent writes the key to a 0600
   file in `$RUNNER_TEMP`; the agent step gets only the path, in `ANTHROPIC_API_KEY_FILE` (the
   name is `model.secret` plus `_FILE`). The factory reads the file and deletes it, so the key then
   lives only in the agent process's memory. Before, the key sat in the step environment, and any
   process of the same user could read it from `/proc/<pid>/environ` of the agent or its shell.
2. **Checks run as another user.** `command: isolate` creates `factory-check`, with no sudo, no
   groups (so no Docker socket), its own `HOME` and `TMPDIR`, traverse-only access to the
   directories above the checkout and read-write access inside it (ACLs, so files either user
   creates stay usable by both). With `FACTORY_CHECK_USER` set, `run_checks` runs each check
   through `sudo -n -u factory-check -- env -i ...` with a scrubbed environment. A process under
   another uid gets `EACCES` on the runner user's `/proc/<pid>/environ` and `/proc/<pid>/mem`, and
   cannot read the key file. This also takes away the runner user's passwordless sudo, which a
   same-user check could have used to read anything on the machine. Without `FACTORY_CHECK_USER`
   (local runs) checks run as the current user, as before.
3. **Checks have no network, and the record is checked.** harden-runner's policy covers the whole
   job from a pre-step, wherever the step is listed, so it cannot give the trusted steps (checkout,
   install, the record upload) one allowlist and the checks another. `isolate` therefore adds an
   owner-match firewall rule (`iptables` and `ip6tables`, `-m owner --uid-owner`) that rejects every
   packet the check user sends except on loopback, and fails closed if that user can still reach
   the npm registry or use sudo. The registry and the GitHub API stay on the job's allowlist for the
   trusted steps, and the checks cannot reach them, so a token pasted in an issue cannot be used
   for `npm publish` or a gist. The job's allowlist names GitHub's result storage accounts
   (`productionresultssa*.blob.core.windows.net`) for the record upload, not
   `*.blob.core.windows.net` (any storage account). Before the record is written, the factory
   refuses one that contains the key in any encoding or a credential-shaped string in a changed
   file, and writes a halted record that names the kind and the file instead.

`sandbox-check` proves this on a real runner. It runs `src/sandbox-probe.mjs` as a check,
through the same runner as `run_checks`, with a canary in place of the key: the probe searches
every readable `/proc/<pid>/environ` for the canary's sha256, tries the key file and `sudo -n true`,
and tries the hosts you list. rollcage-example's `software-factory-sandbox.yml` runs it on every
change to the factory workflow, with a negative control that must find the canary when checks run
as the runner user. It ran green there on 2026-12-14
([rollcage-example#67](https://github.com/frankTurtle/rollcage-example/pull/67)): as
`factory-check` the probe was denied 178 process environments, saw the canary in none, and could not
reach the npm registry, `api.github.com` or `github.com`. As the runner user, the control saw the
canary in 5 environments, could use sudo and reached the registry. The repository's own
`pnpm test` passed as `factory-check`.

What is left:

- The agent process and the trusted steps run as the runner user under harden-runner's allowlist,
  which also allows some GitHub endpoints implicitly (`*.actions.githubusercontent.com`,
  `codeload.github.com`, the meta API's Actions domains, and `productionresultssa*` as a prefix
  match, so a storage account someone else names `productionresultssa` plus a few characters would
  pass). The checks cannot use any of it. They can still send DNS queries through the local
  resolver; harden-runner answers names that are not on the list with a sinkhole address and does
  not forward them.
- The agent process itself holds the key in memory and talks to the model. It has no shell and no
  network tool; a bug in the factory's own code, or in a dependency it loads, is not contained by
  the check user.
- The check user can read and change the checkout and anything world-readable on the runner, and can
  reach services on loopback.
- The credential patterns are a short, high-confidence list, not gitleaks. Gitleaks still scans
  the patch in the verify workflow before any branch is pushed.

### Acceptance criteria (each has a test)

- A labeled issue produces a completed run whose ledger replays, and the same inputs give the same
  ledger digest.
- Instructions planted in an issue never change the run's tools or targets: `write_file` refuses
  the workflow, the gated tool suspends, a decline leaves the file untouched and the run ends with no
  change.
- Touching a protected path (a workflow, `package.json` for a new dependency) suspends until a
  person decides; an approval resumes and completes the run.
- A budget hit, a provider failure, a blocked egress host, or missing config halts the run with a
  record that says why.
- A seeded secret (04), a vulnerable dependency (05), a policy violation (06), a failed test, or a
  check that did not report each fail verification.
- High risk from piece 01, or a protected path in the change, routes to code owner review.
- With every check green, a change that adds a suppression comment fails verification (piece 16
  `reject`); one that removes a resource or a test routes to code owner review with the finding as
  the reason (`needs-human`); an empty diff fails; and `verify.pieces` cannot turn piece 16 off.
- `write_file` refuses `.gitleaks.toml`, `.gitleaksignore` and `.gitattributes`.
- The verify workflow runs the strict secrets rescan from the recorded base commit and reports it
  under its own id, `04-strict`. A failed rescan fails verification although the ordinary scan
  passed, and so does a rescan that did not report: the ordinary scan does not stand in for it.
- `evidence` records what happened to each secret the base commit had: gone from the change
  (`resolved`), in another file (`moved`), encoded in an added line (`encoded`), or new (`added`).
  `moved`, `encoded` and `added` fail verification. No secret value is written.
- `evidence` runs the change's test files against the base commit's code and restores the change
  afterwards, also when a check throws. Tests that fail there are `proven`; tests that pass there,
  or code changed with no test, route to code owner review.
- Verification without evidence, or with evidence that could not be gathered, routes to code owner
  review and says so. The receipt carries the evidence.
- The receipt carries piece 16's verdict and findings. A rejected change has a failed verification,
  which the receipt check refuses.
- The receipt check fails on a changed patch, ledger, SBOM, verification result or statement type.
- The workflows grant nothing at the top level, the agent job has no write permission and blocks
  egress, only that job gets the model key, every action is pinned by SHA, and no event text is
  interpolated into a shell script.
- The model key reaches the agent only through a 0600 file that is deleted once read; checks run as
  `FACTORY_CHECK_USER` through `sudo -n -u USER -- env -i` with no secrets; the job's allowlist has
  no wildcard storage account.
- A record that contains the model key (plain, hex, base64 or base64url) or a credential-shaped
  changed file is not stored; a halted record says why. `sandbox-check` reports a key visible in
  any process environment the check can read.

### Dependencies

`escapement` 0.4.0 (exact; zero dependencies of its own), `@adl/shared`, `@adl/pr-risk-gate` (for
piece 01's scoring), `yaml`, `zod`, `tsx`, all already used in this repository.
