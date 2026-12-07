# 0016. Build the software factory as piece 15, on Escapement

Status: proposed (2026-12-06), for the maintainer to accept.

A software factory turns a labeled issue into a draft pull request. It needs a bounded, replayable
agent loop and guardrails around it. Escapement 0.3.0 already gives the loop: budgets enforced in the
reducer, `readOnly` and `requiresApproval` tool flags, suspend and `resume(ledger, { decision })`, an
exactly replaying ledger and a trajectory eval harness. Rollcage already gives the gates. So the
factory is a new piece that depends on the published `escapement` package at an exact version, and
the two repositories stay separate.

Decisions inside the piece:

- Escapement gates approval per tool, not per argument. Protected paths go through a separate tool,
  `write_protected_file`, with `requiresApproval`; `write_file` refuses them and points to it. No
  change to Escapement was needed.
- The ledger digest is sha256 over Escapement's canonical `serializeLedger`, computed in Rollcage.
- The receipt is an in-toto predicate signed with GitHub artifact attestations (Sigstore keyless),
  as in piece 10, rather than a separate cosign install. `factory.yaml` names it `sigstore-keyless`.
- The agent job is read-only. Verification and publishing run in a second workflow started by
  `workflow_dispatch`, because gitleaks-action (piece 04) does not support the `issues` event, and
  because a separate identity for the checks is the point.
- Piece 01 is used for its deterministic pre-score only, imported from the workspace, so the model
  cannot lower a risk level.
- v1 choices: an Anthropic API key as a repository secret, GitHub-hosted runners with harden-runner
  egress blocking, and `GITHUB_TOKEN` (not a GitHub App). Each is listed as a limit in the README.

Consequences: no released piece changes behavior; `rollcage-init` writes piece 15 only with `--factory`.
