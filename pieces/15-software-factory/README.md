# 15 Software factory

A labeled GitHub issue goes in; a draft pull request comes out, checked by Rollcage's own gates and
carrying a signed record of everything the agent did. The agent loop runs on
[Escapement](https://github.com/frankTurtle/escapement) 0.3.0. Rollcage supplies the guardrails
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
- The agent job holds no write token and no secret but the model key. Outbound network is blocked
  except an allowlist, for the agent and for every program its checks start.
- Hard caps on steps, tool calls, tokens and wall-clock time, enforced by Escapement's reducer.
- A change to workflows, policy, the factory config, dependency manifests or infrastructure stops the
  run until a maintainer labels `factory:approve` or `factory:decline`. The decision and its author
  go into the ledger.
- A separate workflow, under its own identity, rebuilds the change and runs the tests and pieces
  04, 05 and 06. Piece 01 scores the risk and routes high-risk changes to a code owner. The agent's
  claims count for nothing. Any failure means no branch and no pull request.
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
- The sandbox is a GitHub-hosted runner with harden-runner's egress block, not a microVM. Code the
  agent writes runs during its checks, without secrets and without open network, on a runner that
  is thrown away.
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
  R -->|completed| V[verify workflow: tests, 04, 05, 06, 01 risk]
  V -->|any failure| F[no branch, no PR, comment]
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
| `src/factory.ts` | `runFactory` and `resumeFactory`: one Escapement run per issue, a record per outcome. |
| `src/verify.ts` | The verdict from the step results, with piece 01's deterministic risk score. |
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
`.claude/**`, `policy/**`, `risk-gate.yml`); it cannot remove from it.

### Commands

```bash
pnpm --filter @adl/software-factory factory validate --config factory.yaml
pnpm --filter @adl/software-factory factory schema
pnpm demo:15            # offline: a fix, a planted instruction, a dependency, a runaway agent
pnpm --filter @adl/software-factory eval:gate
```

The workflows call the same CLI through `action.yml` (`command: intake | run | resume | apply |
checks | verify | receipt | summary`).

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
- The receipt check fails on a changed patch, ledger, SBOM, verification result or statement type.
- The workflows grant nothing at the top level, the agent job has no write permission and blocks
  egress, only that job gets the model key, every action is pinned by SHA, and no event text is
  interpolated into a shell script.

### Dependencies

`escapement` 0.3.0 (exact; zero dependencies of its own), `@adl/shared`, `@adl/pr-risk-gate` (for
piece 01's scoring), `yaml`, `zod`, `tsx`, all already used in this repository.
