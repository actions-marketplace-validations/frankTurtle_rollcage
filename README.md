# Rollcage

[![ci](https://github.com/frankTurtle/rollcage/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/frankTurtle/rollcage/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/rollcage-init?label=rollcage-init)](https://www.npmjs.com/package/rollcage-init)
[![provenance](https://img.shields.io/badge/npm-provenance-blue)](https://www.npmjs.com/package/rollcage-init#provenance)
[![release](https://img.shields.io/github/v/release/frankTurtle/rollcage)](https://github.com/frankTurtle/rollcage/releases)
[![GitHub Actions](https://img.shields.io/badge/GitHub_Actions-11_reusable_actions-2088FF?logo=githubactions&logoColor=white)](docs/github-actions.md)
[![Marketplace](https://img.shields.io/badge/Marketplace-Rollcage_DevSecOps_Guardrails-purple?logo=github)](https://github.com/marketplace/actions/rollcage-devsecops-guardrails)
[![codeql](https://github.com/frankTurtle/rollcage/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/frankTurtle/rollcage/actions/workflows/codeql.yml)
[![Azure Pipelines](https://dev.azure.com/frankturtle/rollcage/_apis/build/status/rollcage?branchName=develop&label=Azure%20Pipelines)](docs/azure-devops.md)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/frankTurtle/rollcage/badge)](https://scorecard.dev/viewer/?uri=github.com/frankTurtle/rollcage)
[![license](https://img.shields.io/github/license/frankTurtle/rollcage)](LICENSE)

Rollcage is a set of safety checks for GitHub repositories where people write code with AI tools
such as Claude Code, Codex or Copilot. Its core is two things: agent hooks that refuse a set of
risky agent actions before they run (Claude Code, OpenAI Codex CLI, Qwen Code and Gemini CLI share
one policy), and CI checks that score and scan pull requests before they
merge. Around that are helpers that catch leaked keys and measure whether the AI tools are helping.

The pieces that call a model work with Claude by default, or with any OpenAI-compatible model:
OpenAI, Qwen, Gemini, DeepSeek, or a local Ollama or vLLM server. See [docs/models.md](docs/models.md).

The hooks are a guardrail, not a sandbox. They catch the common ways an agent reads a secret,
force-pushes, skips git hooks with `--no-verify`, edits its own rules or calls an unknown host, and they fail closed when they break.
They run as the developer's own user, so they do not stop the developer, or a program the agent
writes and then runs. [docs/threat-model.md](docs/threat-model.md) says exactly what is and is not
covered, and how to add a hard boundary.

The name comes from racing: a roll cage lets a car go fast and still survive a crash.

## Why you might want it

AI tools let a team write a lot more code. Code review, security checks and compliance work don't
speed up on their own, so risky changes slip through, and nobody can say whether the tools pay off.
Rollcage adds the checks and the numbers.

You don't need all of it. Each piece works on its own, and most teams start with three: the agent
rules (02), the pull request risk check (01) and the delivery metrics (03).

## Try it in your repository

You need [Node.js](https://nodejs.org) 24 or newer. In a terminal, go to your repository, make a new
branch, and run:

```bash
npx rollcage-init
```

This looks at your repository and adds the checks that run green in CI today: GitHub workflows, a
policy for coding agents, and a few config files. It never overwrites a file you already have. When
it finishes, it prints the steps left for you, such as adding secrets and turning on branch
protection.

To see what it would do without changing anything, run `npx rollcage-init --dry-run`. The full
options are in [SETUP.md](SETUP.md).

If you use a coding agent, you can ask it to do the setup. Point it at
`https://raw.githubusercontent.com/frankTurtle/rollcage/main/SETUP.md`, which is written for agents.

To see a real repository that uses Rollcage, look at
[rollcage-example](https://github.com/frankTurtle/rollcage-example).
[docs/adopting.md](docs/adopting.md) explains what to turn on first and how to check each step.

## What's in it

Rollcage has 16 pieces. Each one has its own README, tests and a demo.

| # | Piece | The problem it solves | Status |
|---|-------|-----------------------|--------|
| 01 | [PR risk gate](pieces/01-pr-risk-gate/README.md) | Risky changes (auth, infrastructure, dependencies) merge without tests or extra review | Runs in CI |
| 02 | [Agent policy](pieces/02-agent-policy/README.md) | Coding agents can read secrets, force-push or edit their own rules | Runs in CI |
| 03 | [DORA metrics](pieces/03-dora-metrics/README.md) | No proof the AI tools are paying off | Runs in CI |
| 04 | [Secrets guard](pieces/04-secrets-guard/README.md) | A leaked cloud key can be abused within hours | Runs in CI |
| 05 | [SBOM and CVE triage](pieces/05-sbom-vuln-triage/README.md) | Hundreds of vulnerability alerts, and only a few matter | Runs in CI |
| 06 | [Policy gates](pieces/06-policy-gates/README.md) | Compliance problems found only after deployment | Runs in CI |
| 07 | [CI failure triage](pieces/07-ci-failure-triage/README.md) | Nobody can tell a code failure from a flaky pipeline | Runs in CI |
| 08 | [AWS cost explainer](pieces/08-aws-cost-explainer/README.md) | Cloud bill changes nobody can explain | Runs live on AWS |
| 09 | [Postmortem drafter](pieces/09-postmortem-drafter/README.md) | Postmortems are slow and inconsistent | Runs in CI |
| 10 | [Provenance signing](pieces/10-provenance-signing/README.md) | No proof the deployed artifact is the one you built | Run by hand in the example |
| 11 | [RAG onboarding](pieces/11-rag-onboarding/README.md) | New engineers take weeks to find their way around | Runs in CI |
| 12 | [Golden path template](pieces/12-golden-path-template/README.md) | Every repository wires its own pipeline | Runs in CI |
| 13 | [Multi-agent workflow](pieces/13-multi-agent-workflow/README.md) | Agent changes are hard to review | Run live by hand |
| 14 | [AI dev tool eval](pieces/14-ai-dev-tool-eval/README.md) | No fair way to compare AI coding tools | Runs in CI |
| 15 | [Software factory](pieces/15-software-factory/README.md) | Agents that turn issues into pull requests hold write access and grade their own work | Run live in the example |
| 16 | [Fix verifier](pieces/16-fix-verifier/README.md) | An agent can make a scanner pass by silencing the finding instead of fixing it | Offline demo |

What the status column means:

- Runs in CI: it runs with passing checks in [rollcage-example](https://github.com/frankTurtle/rollcage-example).
  That shows it works end to end, not that it catches everything; each piece's README lists its limits.
- Run live in the example: piece 15 turned real issues into verified draft pull requests using the
  live Claude API. Its approve, decline, failed-check and budget-stop paths each ran once.
- Runs live on AWS: piece 08 is deployed in live mode in a sandbox account and read the real Cost
  Explorer data on 2026-12-14.
- Offline demo: it works with recorded data and recorded model answers, but hasn't been tested
  against the live service yet. For piece 16 (no model, no service) it means the tests and the demo
  with the real gitleaks binary pass, but it has not yet run in the example's CI or in a live
  factory run.

Every known gap and the plan to close it is in [docs/follow-ups.md](docs/follow-ups.md).

## How to use a piece

There are two ways:

1. Run `npx rollcage-init`, which sets up the pieces that run in CI for you.
2. Use a piece directly in a workflow. Fourteen pieces are
   [reusable GitHub Actions](docs/github-actions.md), for example
   `uses: frankTurtle/rollcage/pieces/02-agent-policy@<commit-sha>`. Pin pieces by commit SHA, as
   the example does. The umbrella `frankTurtle/rollcage@<sha>` action calls its pieces by release
   tag, because a composite action cannot refer to its own commit. Others are files you copy into
   your repository, such as a Claude Code hook or a config file.

On Azure DevOps, `npx rollcage-init --ci azure-devops` writes an `azure-pipelines.yml` that uses the
templates in [`azure/`](azure). [docs/azure-devops.md](docs/azure-devops.md) lists which pieces run
there.

## How it makes decisions

- Code makes the decisions, and the AI model only explains them. Pass or fail, thresholds and policy
  live in code. The model classifies, summarizes and drafts, and its answers are checked against a
  schema.
- If the model is unavailable, the deterministic score still decides, so a high-risk change still
  fails rather than being waved through.
- The agent hook fails closed: a crash, a bad config, an unwritable log or a command it cannot
  parse is a refusal. It is heuristic about which commands are risky; see
  [docs/threat-model.md](docs/threat-model.md) for the known gaps.
- Each agent session opens with `Rollcage guard loaded`, plus the release and a fingerprint of the
  policy in force, before any tool call. Agents load project hooks only when the session starts in
  that folder (and Claude Code only in a trusted one) and say nothing when none loaded, so a
  missing line means a missing guard. A broken setup says `Rollcage guard NOT ready` and why.
  See [guard loaded at session start](pieces/02-agent-policy/README.md#guard-loaded-at-session-start).
- Decisions go to an audit log where each entry is chained to the one before it, so edits show.
  The agent's log is written by the same user the agent runs as, so on its own it cannot prove
  every action was recorded. Rollcage exports it into the pull request, CI checks that merged
  history was never edited, cut or rewritten, and signs its head with Sigstore. What that does and
  does not cover: [tamper-evident audit trail](pieces/02-agent-policy/README.md#tamper-evident-audit-trail).
- Tests never touch the network.
- The compliance mappings in this repository are examples, not compliance attestations.

## Working on Rollcage itself

```bash
git clone https://github.com/frankTurtle/rollcage.git && cd rollcage
pnpm install
pnpm check        # lint, format check, typecheck, tests with coverage
```

You need Node.js 24 or newer and pnpm. A few pieces need extra tools: piece 11 needs uv, piece 05's
live mode needs syft and grype, piece 06 needs conftest and opa, and piece 10's demo needs cosign.

Every piece has an offline demo that gives the same result every time:

```bash
pnpm demo:01   # PR risk gate: three PRs, before and after the gate
pnpm demo:02   # agent policy: blocked tool calls and the audit trail
pnpm demo:03   # DORA metrics: five numbers before and after a (synthetic) rollout
pnpm demo:04   # secrets guard: pre-commit block and the webhook handler (needs gitleaks)
pnpm demo:05   # SBOM triage: 20 findings down to a prioritized list with code evidence
pnpm demo:06   # policy gates: a Terraform plan fails with control ids, then passes after the fix
pnpm demo:07   # CI triage: failed runs classified, one flaky test gets a quarantine proposal
pnpm demo:08   # AWS cost: a weekly week-over-week explanation from fixture cost data
pnpm demo:09   # postmortem: a redacted, blameless draft from logs, chat and deploys
pnpm demo:10   # provenance: sign a tarball, change one byte, the deploy gate blocks it
pnpm demo:11   # RAG onboarding: cited answers and a refusal (needs uv)
pnpm demo:12   # golden path: scaffold a service and run its pipeline locally
pnpm demo:13   # multi-agent: planner to reviewer, human approval, exact replay
pnpm demo:14   # tool eval: weighted scorecard and ranking
pnpm demo:15   # software factory: a fix, a planted instruction suspended, a budget halt, a receipt
pnpm demo:NN:reset   # restore the before state for another take
```

## More reading

- [SETUP.md](SETUP.md): every setup option
- [docs/threat-model.md](docs/threat-model.md): what Rollcage defends against, its assumptions and known gaps
- [docs/adopting.md](docs/adopting.md): the order to turn things on, with a check at each step
- [docs/github-actions.md](docs/github-actions.md): the reusable actions and their inputs
- [infra/deploy-access](infra/deploy-access/README.md): a least-privilege deploy role for the AWS demo stacks
- [docs/follow-ups.md](docs/follow-ups.md): known gaps and what is left to prove
- [docs/sources.md](docs/sources.md): the research behind the problem statements
- [CHANGELOG.md](CHANGELOG.md): what changed in each release

## About

Rollcage is maintained by Barret "Bear" Nobel ([frankTurtle](https://github.com/frankTurtle)). To
contribute, read [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, follow
[SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
