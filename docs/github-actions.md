# Use Rollcage as GitHub Actions

Fourteen pieces ship as composite actions. Call them with `uses:` from any repository. No copying,
no fork.

```yaml
- uses: frankTurtle/rollcage/pieces/02-agent-policy@<commit sha> # v0.16.0
```

Pin to a full commit SHA and keep the version in a comment, so Dependabot can propose upgrades.
A tag such as `@v0.6.0` also works, but a tag can move.

| Piece | Action path | What it does | Needs |
| ----- | ----------- | ------------ | ----- |
| 01 | `pieces/01-pr-risk-gate` | Scores a pull request from its diff, posts one comment, enforces test and approval rules | `pull-requests: write` on a `pull_request` job |
| 02 | `pieces/02-agent-policy` | Fails if the agent policy, Claude Code guardrail settings or hook are missing or weakened, or the exported audit trail was edited, cut or rewritten; outputs a predicate to sign | `contents: read`; `fetch-depth: 0` for `audit-base`; `id-token` and `attestations: write` to sign |
| 03 | `pieces/03-dora-metrics` | Weekly delivery metrics, split at the date AI tools were rolled out | `actions`, `deployments`, `issues`, `pull-requests`: read |
| 04 | `pieces/04-secrets-guard` | gitleaks scan of a pull request, a push or the full history | `fetch-depth: 0` checkout; `GITLEAKS_LICENSE` for organizations |
| 04 | `pieces/04-secrets-guard/strict` | Rescans only the commits a change adds with `gitleaks:allow` ignored, no `.gitleaksignore` and the base commit's config | `fetch-depth: 0` checkout; a `base` commit |
| 05 | `pieces/05-sbom-vuln-triage` | SBOM and CVE triage; fails on a known-exploited finding at or above a severity | `contents: read` |
| 06 | `pieces/06-policy-gates` | OPA and Rego policies over Terraform plans and workflow YAML | `contents: read` |
| 07 | `pieces/07-ci-failure-triage` | Read-only weekly classification of failed CI runs | `actions: read` |
| 09 | `pieces/09-postmortem-drafter` | Drafts a blameless postmortem from an incident bundle, with secrets removed before any model call | `contents: read` |
| 11 | `pieces/11-rag-onboarding` | Answers onboarding questions from your own docs with verbatim `file:line` citations, and refuses when the docs are silent | `contents: read`; a model key (`llm-api-key`) for `llm: live` |
| 12 | `pieces/12-golden-path-template` | Fails if the repository is missing golden path files or has unpinned third-party actions | `contents: read` |
| 14 | `pieces/14-ai-dev-tool-eval` | Scores an AI coding tool scorecard with weights and gates, ranks the tools, and optionally checks the evidence links (live with `links-live: true`) | `contents: read` |
| 10 | `pieces/10-provenance-signing` | Attests a build artifact, or blocks a deploy unless its attestation verifies | `id-token` and `attestations: write` to attest |
| 15 | `pieces/15-software-factory` | One step of the software factory (intake, run, resume, evidence, verify, receipt); used by the two workflows `rollcage-init --factory` writes | see `pieces/15-software-factory/templates/` |
| 16 | `pieces/16-fix-verifier` | Reads a diff for signs that a check was silenced, not fixed: fails on a new suppression comment; flags scanner, test and coverage config changes, removed or switched-off infrastructure resources, and removed, skipped or hollowed-out tests | `contents: read`; `fetch-depth: 0` checkout |

Each action's inputs are listed in its `action.yml`. Pieces 07, 09 and 11 take `llm-provider`,
`llm-base-url`, `llm-model` and `llm-api-key`, so they can use Anthropic or any OpenAI-compatible
model; see [models.md](models.md).

## One action for everything

The repository root is an action too. Pick a gate with `piece`:

```yaml
- uses: frankTurtle/rollcage@<sha> # v0.16.0
  with:
    piece: sbom
    fail-on: high
```

`piece` is one of `risk-gate`, `agent-policy`, `dora`, `secrets`, `sbom`, `policy-gates`, `ci-triage`,
`postmortem` (give the bundle directory as `bundle-dir`), `golden-path` or `provenance`. The root action carries the common inputs; the per-piece actions above carry all of
them. The root action calls each piece at the same release tag, so one version covers everything.

## One workflow, five gates

```yaml
name: rollcage
on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  gates:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: frankTurtle/rollcage/pieces/02-agent-policy@<sha> # v0.16.0
      - uses: frankTurtle/rollcage/pieces/04-secrets-guard@<sha> # v0.16.0
        with:
          license: ${{ secrets.GITLEAKS_LICENSE }}
      - uses: frankTurtle/rollcage/pieces/05-sbom-vuln-triage@<sha> # v0.16.0
      - uses: frankTurtle/rollcage/pieces/06-policy-gates@<sha> # v0.16.0
      - if: github.event_name == 'pull_request'
        uses: frankTurtle/rollcage/pieces/01-pr-risk-gate@<sha> # v0.16.0
```

Jobs that hold different permissions should stay separate, as in
[rollcage-example](https://github.com/frankTurtle/rollcage-example/blob/main/.github/workflows/ci.yml).
`npx rollcage-init` writes this layout for you.

## Notes

- The actions install their own dependencies with pnpm on the runner. They need a Linux runner.
- Actions that use `pnpm` rely on corepack. Your repository does not need to use pnpm.
- Pieces 08, 11 and 13 run from a clone, not as actions.
