# Changelog

## Unreleased

## 0.17.0 (2026-12-22)

- **Piece 16, the fix verifier: a check on how a scan went green.** We reproduced a gap with the
  real gitleaks binary: a planted credential stops being reported once the same change adds a
  `gitleaks:allow` comment, a `.gitleaksignore` entry or a `.gitleaks.toml` allowlist, and the
  software factory then passed that change at low risk. Piece 16 reads a unified diff and returns
  `pass`, `reject` or `needs-human` from fixed rules, with no model call: a new inline suppression
  (`gitleaks:allow`, `checkov:skip`, `tfsec:ignore`, `trivy:ignore`, `nosemgrep`, `# nosec`,
  `pragma: allowlist secret`, `trufflehog:ignore`, `kics-scan ignore`, `#ts:skip=`, `NOSONAR`,
  CodeQL's `lgtm[...]`) is rejected; a scanner, test or coverage config change, a removed or
  switched-off resource (Terraform, Bicep, CloudFormation, Kubernetes; `count = 0`), and a removed,
  skipped or hollowed-out test go to a person. An empty or unreadable diff is never a pass. It ships as a CLI, a
  composite action and a demo. It catches known tricks; it does not prove a fix is correct
  ([ADR 0020](docs/decisions/0020-fix-verifier-verdict-rules.md)).
- **Piece 04 gains a strict rescan (`pieces/04-secrets-guard/strict`).** It scans only the commits
  a change adds, with `gitleaks:allow` ignored, no `.gitleaksignore` and the base commit's config,
  so a secret cannot hide behind a suppression the change brings or one that already existed. The
  software factory's verify workflow runs it after the ordinary scan and reports it as `04-strict`.
  **Breaking for factory adopters:** verification now fails with "04-strict: did not report" until
  the verify workflow has the new step, so re-run `rollcage-init --factory` (or copy the template)
  when you re-pin.
- **Fix evidence in the software factory.** Verification now also asks whether the change fixed
  anything ([ADR 0021](docs/decisions/0021-fix-evidence.md)). A new `evidence` command scans the
  base commit and the change with suppressions off and compares them by secret: `resolved`, or
  `moved`, `encoded` and `added`, which fail verification. It also runs the change's test files on
  the base commit's code: `proven` when they fail there; `not-proven` and `no-test` route to code
  owner review, as does missing evidence. The evidence is in `verification.json`, the summary and
  the receipt, with a fingerprint in place of any secret. `pnpm demo:15 evidence` shows it. Re-run
  `rollcage-init --factory` (or copy the template) to get the new step; without it every factory
  pull request goes to a code owner with "fix evidence was not gathered".
- **Piece 15 runs piece 16 on every agent change.** A `reject` fails verification (no branch, no
  pull request); `needs-human` routes the pull request to code owner review with the findings; the
  verdict is in `verification.json`, the pull request body and the signed receipt
  (`verification.fixVerifier`). It is always on and cannot be disabled in `factory.yaml`.
  `.gitleaks.toml`, `.gitleaksignore` and `.gitattributes` are now fixed protected paths, so an
  existing factory run that writes one of them suspends for approval.
- **Piece 01's `parseDiff` keeps line text.** Each file now carries `addedText` and `removedLines`
  (old line number and text), which piece 16 reads. Counts and added line numbers are unchanged.
- **Piece 02 blocks `tsc --runExternalCode`.** TypeScript 7.1 added content mappers: packages
  listed in `tsconfig.json` whose programs `tsc` starts to type-check files such as `.sql` or
  `.vue`. A new `external-code` rule refuses the `--runExternalCode` flag that lets them run, on
  any command and in any case (`npx tsc`, `pnpm exec tsc`, `npm run typecheck -- ...`), and
  allows `--runExternalCode false`. The policy text gains a matching clause, and the threat model
  lists content mappers as a known gap: the rule cannot see the flag inside a `package.json`
  script or an editor that already trusts the folder.

## 0.16.0 (2026-12-17)

- **Piece 02 blocks agents from skipping git hooks.** A new `skip-hooks` rule refuses
  `--no-verify` on any git subcommand (commit, push, merge, rebase, am, and git's own
  abbreviations of it), `git commit -n` alone or inside a flag cluster such as `-anm`, and hook
  managers switched off through the environment: `HUSKY=0`, `HUSKY_SKIP_HOOKS`, `LEFTHOOK=0`,
  `LEFTHOOK_EXCLUDE`, and pre-commit's `SKIP=` when set for `git` or exported. The
  `protected-path` rule now also refuses the same command-running git keys (`core.hooksPath`, `alias.*`, ...) when
  they come through `GIT_CONFIG_PARAMETERS` or `GIT_CONFIG_KEY_<n>` instead of `-c`, and any config
  file named by `GIT_CONFIG_GLOBAL` or `GIT_CONFIG_SYSTEM`. It applies to every agent the guard covers. The policy text
  gains a "Skip git hooks" clause. CI still runs the same checks, so this closes the shortcut on
  the laptop; it is not the gate.

## 0.15.0 (2026-12-17)

- **Piece 02 says at session start that the guard is loaded.** A new `hook start` command, wired
  as a `SessionStart` hook in the Claude Code, Codex, Qwen Code and Gemini CLI templates, opens
  every session with `Rollcage guard loaded (<release>, <agent>): policy <file> sha256:<fingerprint>`,
  or `Rollcage guard NOT ready` and the reason when the pre-tool hook, the config or the audit log
  is broken. Project hooks load only when the session opens in that folder and no agent says when
  none loaded; now a missing line means a missing guard. It logs a `session-start` audit record,
  `audit reconcile` reports whether the session has one, `selftest` runs the SessionStart command,
  and `check` notes settings without it. Re-run `rollcage-init` (or copy the template's
  `SessionStart` block) to add it. Checked live in Claude Code 2.1.351.

## 0.14.0 (2026-12-16)

- **Piece 02 guards OpenAI Codex CLI, Qwen Code and Gemini CLI, not just Claude Code.** One hook
  and one policy: each agent's tool calls are mapped onto the same checks (`src/agents.ts`), and
  `hook pre|post` takes `--agent` (or detects the agent). Codex's `apply_patch` is parsed in full;
  every added, updated, deleted and moved-to path goes through the write rules, a patch that does
  not parse is denied, and `apply_patch <<EOF` sent as a shell command is checked too. Templates
  for `.codex/hooks.json`, `.qwen/settings.json` and `.gemini/settings.json`; `check --agent` and
  `selftest --agent` per agent (default: the `agents` list in `.rollcage.json`, else Claude Code).
  `rollcage-init --agent claude,codex,qwen,gemini` writes them. Proven live against Codex CLI
  0.177.4, Qwen Code 0.30.0 and Gemini CLI 0.73.0 with a local mock model
  ([live proof](pieces/02-agent-policy/demo/live-proof-agents.md)); per-agent off switches and
  blind spots are in [docs/threat-model.md](docs/threat-model.md). See
  [ADR 0019](docs/decisions/0019-agent-adapters.md).
- Piece 02 reads its config from `.rollcage/agent-policy.yml` or `.claude/agent-policy.yml` and
  writes the audit log next to it. With both files present every call is blocked
  (`config-error`) and `check` reports `policy-config-conflict`.
- Piece 02 always protects every supported agent's project and user hook settings, trust and
  approval files (`.codex/**`, `~/.codex/**`, `.qwen/**`, `.gemini/**`, ...), `.rollcage/**` and
  `.rollcage.json`, on top of `protected_paths`.
- Fix: a protected `dir/**` glob also matched a sibling such as `dir-other` once `dir` existed.
- The exported audit trail pairs Gemini CLI's pre and post records, which carry no tool call id.

## 0.13.0 (2026-12-16)

- `rollcage-init`, `create-rollcage`, the root action pins, the piece 12 scaffold default and the
  Azure template `rollcageRef` defaults move to v0.13.0.
- **Any model, not just Claude.** A new OpenAI-compatible client (`OpenAiCompatibleLlm`) and one
  factory (`createLlm`) let every piece that calls a model use OpenAI, Qwen, Gemini, DeepSeek,
  OpenRouter or a local Ollama or vLLM server. Set `ROLLCAGE_LLM_PROVIDER=openai`,
  `ROLLCAGE_LLM_MODEL`, `ROLLCAGE_LLM_BASE_URL` and `ROLLCAGE_LLM_API_KEY`. Anthropic stays the
  default and `ANTHROPIC_*` settings work unchanged. Pieces 07, 09 and 11 gain `llm-provider`,
  `llm-base-url`, `llm-model` and `llm-api-key` inputs (`anthropic-api-key` is deprecated). The
  software factory accepts `model.provider: openai` with a `baseUrl` whose host must be in its
  egress allowlist. Piece 11's Python client mirrors the change. See `docs/models.md` and ADR 0018.
- OpenAI-compatible models get JSON mode by default (`ROLLCAGE_LLM_JSON_MODE=object`). `schema`
  sends the reply's JSON Schema so the server enforces its shape, and `off` sends neither. A schema
  failure now names the field that broke. Piece 13 accepts a turn that leaves out `say` when it
  calls tools, and a bare JSON answer as a final turn. Tested on a laptop against Ollama with
  `qwen3:8b` and no API key: piece 01 used the model's review, piece 09 wrote its draft from the
  model with `schema`, and piece 13 reached approval in 1 of 2 live runs and replayed identically.
- **The AWS demo stacks no longer deploy as root.** A new
  [infra/deploy-access](infra/deploy-access/README.md) stack adds a deploy user that can only assume
  a `rollcage-deployer` role. That role changes `rollcage-*` stacks only through a CloudFormation
  execution role, and every role a stack creates must carry a permissions boundary. Pieces 04 and
  08 take a `PermissionsBoundaryArn` parameter. Piece 04's webhook secret is now named
  `<stack>/webhook-secret` and piece 08's schedule `<stack>-weekly`, so both fall under the
  `rollcage` prefix; updating an existing stack replaces them.
- Rollcage's own PR risk gate makes the model review opt-in: it runs only on pull requests with
  the `model-review` label. Without the label the gate uses the deterministic pre-score and makes
  no paid call. The piece 01 README shows the same pattern for adopters.

## 0.12.0 (2026-12-15)

- `rollcage-init`, `create-rollcage`, the root action pins, the piece 12 scaffold default and the
  Azure template `rollcageRef` defaults move to v0.12.0.
- **Piece 13 runs live without format failures.** It moves to Escapement 0.4.0, and live runs use
  native Anthropic tool calls (`anthropicProvider` in `@adl/shared/escapement`), with an 8192-token
  reply ceiling (`max_output_tokens`). On 0.3.0, 1 of 3 live runs reached approval; on this
  version, 5 of 5 did, with no repair turns, and every run replayed identically. The README's eval
  section now points at `src/eval-cases.ts` and `evals/run.ts`.
- Piece 15 moves to Escapement 0.4.0. Its Claude adapter is now the shared `llmProvider`, which
  sends the run's reply ceiling, repairs a cut-off reply, retries rate limits and outages, and
  records the usage the API reports.
- The shared LLM client reports `stopReason` and `usage`.

## 0.11.0 (2026-12-14)

- `rollcage-init`, `create-rollcage`, the root action pins, the piece 12 scaffold default and the
  Azure template `rollcageRef` defaults move to v0.11.0.
- **Every "Offline demo" piece now runs live.** Piece 07 triages real CI failures in
  rollcage-example and leaves out Dependabot update jobs. Piece 08 runs on AWS Lambda with a
  model-written summary. Piece 09 drafts a postmortem in CI from a real incident. Piece 11 answers
  onboarding questions in CI. Piece 14 scores a real tool trial. The README table says how each one
  is proven.
- New composite actions for piece 11 (`rag-onboarding`, which also accepts single-file sources) and
  piece 14 (`ai-tool-eval`). Thirteen pieces now ship as reusable actions. Piece 03's action takes
  fixed `since` and `until` days.
- Piece 08's grounding check accepts the reporting threshold in model summaries. Before this fix it
  rejected every model summary. Pieces 08 and 09 replay real recorded model replies in their demos.
- Piece 09 replaces only exact bare logins (so "Claude API" stays intact), keeps the end of long
  events, and lists `pseudonymizedAuthors` in its redaction report.
- **Piece 15 keeps the model key away from the agent's checks.** The key is read from a file, the
  checks run as a separate `factory-check` user with no network access, the run record is scanned
  for the key and credential shapes before upload, and egress is narrowed. See
  [docs/threat-model.md](docs/threat-model.md).
- The shared LLM client takes an optional `effort` (sent as `output_config.effort`) and reports a
  reply cut off at the token limit instead of returning empty text. Piece 01's model review uses low
  effort with 4,000 max tokens, which fixes the "Unexpected end of JSON input" fallback.

## 0.10.0 (2026-12-14)

- **Azure DevOps.** New Azure Pipelines templates in `azure/` run pieces 01, 02, 04, 05, 06 and 10:
  one step template per piece, plus `azure/jobs/gates.yml` that runs them all. Scanners install at
  pinned versions and are checked against SHA-256 digests. Piece 01 posts its comment on Azure Repos
  pull requests (`--platform azure-devops`). Piece 10 signs with your own cosign key and writes a
  signed SLSA provenance statement. `rollcage-init --ci azure-devops` writes an `azure-pipelines.yml`.
  [docs/azure-devops.md](docs/azure-devops.md) lists what runs where. This repository's own
  `azure-pipelines.yml` runs the templates on every push to `develop` and `main`. The results appear
  as Azure Pipelines checks on GitHub and in the README badge.
- **Piece 06 checks Azure Bicep.** It compiles `.bicep` files to ARM JSON with `bicep build` (or
  `az bicep build`) and applies three new rules. PG007: Storage blocks anonymous access, requires
  HTTPS and TLS 1.2. PG008: Key Vault has purge protection and restricted network access. PG009:
  RBAC grants no Owner-level roles or wildcard actions. A template that fails to compile blocks the
  gate. The workflow rules no longer read `azure-pipelines.yml` as a GitHub workflow.
- Piece 01 treats `.bicep`, `.bicepparam` and Azure Pipelines YAML as high-risk paths.
- Security: fixes for findings from CodeQL and OpenSSF Scorecard (regex, URL sanitization, per-ID
  advisory ignores for demo fixtures).

## 0.9.1 (2026-12-09)

- `rollcage-init`, `create-rollcage`, the root action pins and the piece 12 scaffold default move to v0.9.1.
- `rollcage-init` and `create-rollcage` ship a README on npm.
- `publish-init` skips a package version that is already on npm, so re-running a partly failed release
  publishes the rest. create-rollcage now publishes through npm trusted publishing.

## 0.9.0 (2026-12-09)

- `rollcage-init`, `create-rollcage`, the root action pins and the piece 12 scaffold default move to v0.9.0.
- Piece 02 hardening after an external review. A core set of paths is now always protected, whatever
  `protected_paths` says: project and user Claude settings, `.claude/agent-policy.yml`,
  `.claude/hooks/**`, `.claude/audit/**`, `.agent-audit/**`, `.git/hooks/**` and `.git/config`.
  Paths are judged by their symlink target too. Inline interpreter code (`python -c`, `node -e`, ...)
  is scanned for secret paths, protected paths and URLs. `git config` and `git -c` for keys that run
  commands (`alias.*`, `core.hooksPath`, `core.sshCommand`, ...) are refused.
- **Breaking for `agent-policy check`:** `.claude/settings.json` must set `"disableAllHooks": false`
  (otherwise a user-level setting can switch the hooks off), and the blocking PreToolUse hook must
  match every tool. The settings template and `rollcage-init` already do both; existing adopters add
  the one line.
- New [docs/threat-model.md](docs/threat-model.md): assets, actors in and out of scope, assumptions,
  what each control guarantees, known gaps and how to add a hard boundary. README claims narrowed to
  match.
- Piece 02, tamper-evident agent audit trail: `agent-policy audit export` copies new hook records into
  `.agent-audit/` for the pull request; `audit verify` (run by the action) fails on edited, missing,
  reordered or unfinished records and, with the new `audit-base` input, on any change to merged
  history; on the default branch the workflow `rollcage-init` writes signs the verified trail with
  `actions/attest`. `audit reconcile` compares the log with Claude Code's own transcript to find calls
  the hook never saw. The README says what this does and does not guarantee.
- `@adl/shared`: `verifyAuditLines` checks a chain segment from a given start hash and reports the head.

## 0.8.0 (2026-12-07)

- Piece 15, software factory: a labeled issue becomes a verified draft pull request. The agent loop runs on
  Escapement 0.3.0 with budgets from `factory.yaml`, a read-only agent job behind an egress block, approval
  labels for protected paths, an independent verification workflow (tests, pieces 04, 05, 06, piece 01 risk
  routing) and a receipt signed keyless with GitHub artifact attestations. Run live in rollcage-example
  (verified draft PR, approve, decline, failed verification and budget halt).
  Transient Claude API failures are retried.
- `rollcage-init --factory` adds piece 15 and the pieces it needs. The default set is unchanged.
- Piece 05 keeps the SBOM it scans: with `--live --out`, it writes `sbom.cdx.json`, and the action exposes it as
  the `sbom` output. Piece 15 signs that file's digest instead of running syft a second time.
- `create-rollcage`: `npm create rollcage` forwards to `rollcage-init` of the same version; published with it.

## 0.7.0 (2026-12-06)

- `rollcage-init`, the root action pins and the piece 12 scaffold default move to v0.7.0.

- Dev-only audit findings cleared (`cross-spawn`, `minimatch` overrides); CI now runs `pnpm audit`. `.nvmrc` pins Node 24.
- `scripts/release-prep.mjs` (`pnpm release:prep <version>`) bumps every version pin and cuts the changelog.
- Pieces 09 (postmortem drafter) and 12 (golden path check) are composite actions and root `piece:` values
  (`postmortem`, `golden-path`), so ten pieces are now `uses:` targets.
- Piece 12 scaffolds against the current release instead of v0.4.0; its tests follow `DEFAULT_REF`.
- CodeQL (JavaScript/TypeScript and Actions) and OpenSSF Scorecard workflows, SHA-pinned, with badges.
- README drops the empty video column and quotes no statistics.
- README badge linking to the GitHub Marketplace listing.
- README opens with a five-point "What this proves" section for engineering leaders.

## 0.6.1 (2026-11-26)

- Root action renamed to `Rollcage DevSecOps Guardrails`: the name `Rollcage` is taken on GitHub, which blocked the
  Marketplace listing. The action pins and the `rollcage-init` default move to v0.6.1.

## 0.6.0 (2026-11-26)

- `rollcage-init` defaults to the v0.6.0 release.
- README badge linking to the GitHub Actions catalog.

- Root `action.yml`: one umbrella action (`uses: frankTurtle/rollcage@<sha>` with `piece:`) for a GitHub Marketplace
  listing. A test keeps its pins on one version and pointing at real pieces.

- Pieces 02 and 04 are composite actions (`pieces/02-agent-policy`, `pieces/04-secrets-guard`), so eight pieces are now
  `uses:` targets. New `docs/github-actions.md` lists them all.
- `rollcage-init` and the piece 12 template call those actions instead of cloning rollcage or inlining gitleaks.

## 0.5.2 (2026-11-25)

- README badges: CI, npm version, npm provenance, release and license. The example repo gets a CI badge.

## 0.5.1 (2026-11-25)

- `rollcage-init` defaults to the v0.5.0 release instead of v0.4.0. Version 0.5.1 is the first published by
  GitHub Actions with provenance.
- `docs/readiness.md` names the npm package as the install path.

## 0.5.0 (2026-11-25)

- The installer is published to npm as `rollcage-init` (`npx rollcage-init`), with provenance via trusted
  publishing. The curl command still works as a fallback.

## 0.4.1 (2026-11-25)

- The scaffold, `init` and docs default to the v0.4.0 release. Piece 10 attestation proven on a real run.
- `SETUP.md`: states the `origin` remote and first-commit requirements, uses full links, and says how to
  test the hook by hand. Found by testing the installer on a fresh repository.
- Dependencies: zod 4 (clears the high advisory) and vitest 4.1.12.

## 0.4.0 (2026-11-25)

- `init/rollcage-init.mjs`: one command that sets Rollcage up in an existing repository (pieces 01
  to 06 and a manual 10 workflow), pinned to a commit SHA, never overwriting files. `SETUP.md` and
  `llms.txt` give coding agents the same steps at a stable URL.
- README: a plain-English what, who and why section at the top.
- Live proofs (see `docs/live-proof-report.md`): pieces 05, 06, 07, 09, 11, 12 and 13 were run
  against the real tools and model. Real Grype, syft, Terraform plan and GitHub log output is now
  pinned as fixtures. Piece 11's recorded responses are real model output and its baseline is 100%.
- Piece 06: PG002 matches an encryption resource that points at its bucket by reference, which is
  what a real plan contains.
- Pieces 05 and 08: the live model calls asked for too few tokens and fell back to the template.
- Piece 07: strips the byte order mark real job logs start with. Piece 05: table column spacing.
- Piece 11: `fixtures --with-model`. Piece 12: template Markdown tables are formatted.

## 0.3.0 (2026-11-25)

- Piece 13 moves to Escapement 0.3.0: the four agents run as an Escapement `pipeline()` with linked
  ledgers, model turns go through `textProvider`, tool handlers are typed from their schemas, and
  replay and evals use `replayProvider` and `caseFromLedger`. `LlmModelProvider` is now the
  function `llmModelProvider`, and a malformed model reply is repaired inside the run instead of
  retried once outside it.
- Piece 10's attestation job is enabled for manual runs (`workflow_dispatch`) only, and its SLSA
  level claims are sourced.
- Piece 02 blocks agents from editing the guard's own config and source (`protected_paths`).
- Shared helpers moved into `@adl/shared`: `selectLlm`, `unifiedDiff`, the markdown link checker
  and `daysBetween`; `completeStructured` rejects zod schemas that use `.transform`.
- Piece 05's feed parsers are pinned to real KEV and EPSS responses; piece 08 was deployed once in
  fixture mode.
- `docs/adopting.md`: a guide for adopting the library in a real project, with an example project
  that pins a release tag.
- Docs: unconfirmed statistics removed from `docs/sources.md`, and ADR 0011 recorded as never issued.

## 0.2.0 (2026-11-25)

- Pieces 05 to 14, built in parallel and in review: SBOM and vulnerability triage (Syft, Grype,
  KEV, EPSS, code evidence), policy gates (OPA/Rego with conftest, illustrative NIST SP 800-171
  mapping), CI failure triage (signatures, flip-rate history, quarantine proposals), AWS cost
  explainer (SAM app, not deployed), postmortem drafter (redaction before any model call),
  provenance signing (deploy gate; the attestation job is disabled until approved), RAG onboarding
  (Python, cited answers, refusals, eval gate), golden path template (scaffold CLI and reusable
  workflows), multi-agent workflow (built on Escapement 0.2.0, approval checkpoint, exact replay)
  and AI dev tool evaluation (rubric, pilot plan, weighted scorecard).
- Video hooks for pieces 06 and 12 no longer cite unverified statistics.

## 0.1.0 (2026-11-25)

- Piece 04 deployed to AWS (us-east-1) and tested with signed webhooks and a canary IAM user. The
  live test found that tagging a user with `#` in the value fails; the tag separator is now `:`,
  and a failed tag no longer hides a successful deactivation or skips the notification. Template
  gains `RetainAuditTable` so a demo stack deletes in one command; `canary.template.yaml` added;
  every resource is tagged `project=rollcage`. Video 01's DORA hook is now sourced.

- Release prep: security contact set; the unsourced "$40K" hook dropped; AWS facts for piece 04
  checked against AWS docs (runtime `nodejs24.x`, SDK bundled, Lambda bundled by `build:lambda`
  because the SAM esbuild builder cannot resolve the workspace dependency); the agent-policy hook
  gets `selftest` (`pnpm policy:selftest`) so a broken hook is caught before it blocks a session.

- MVP review fixes: guard sees through wrappers with option values (`xargs -I`, `timeout -s`) and
  `find -exec`, and no longer trusts `~user` paths; the risk gate reads git-quoted (non-ASCII) paths
  and fails closed on unreadable ones; the policy check requires `onFailure: block` on the
  PreToolUse hook; secrets guard distinguishes gitleaks failures from leaks, records retries as
  `already-inactive`, treats notification failures as non-fatal, and audits unreadable alerts; DORA
  deployment paging no longer assumes an undocumented order; the duplicate CI secrets scan is gone.

- Piece 04, secrets guard: gitleaks pre-commit wrapper with block records, CI scan template, SAM app
  (webhook signature check, scoped deactivation, dry-run default, audit table) and an offline demo.
  Not deployed; AWS documentation pages could not be read in this session. `shared/ts` gains
  median/percentile helpers.
- Piece 03, DORA metrics: all five DORA metrics from the GitHub API (Deployments API, releases or
  workflow runs), before/after split, JSON, HTML and CFO summary outputs, synthetic demo history.
  `shared/ts` gains a YAML config helper, a seeded random helper and a GitHub REST transport (auth,
  API version, pagination, redacted errors) now used by pieces 01 and 03.
- Piece 02 fixes found by using the hooks on this repo: BSD `sed -i ''` and wildcard handling.
- Piece 02, agent policy: policy template, Claude Code PreToolUse/PostToolUse hooks (secret reads,
  force-push, writes outside the repo, host allowlist), shell command analyzer, hash-chained audit
  trail, repo check for CI, metrics, offline demo. `shared/ts` gains the glob matcher and a file
  lock; `AuditLogger` now appends under that lock and reads only the log tail.
- Piece 01, PR risk gate: deterministic pre-score, schema-validated model review with citation
  checks, test and approval policy, in-place PR comment, hash-chained audit log, metrics command,
  GitHub Action, Claude Code skill, offline demo.
- Process: gitflow, Conventional Commits (enforced by a commit-msg hook), PR checklist.

- Phase 0: repo scaffold, root CI, pre-commit with gitleaks, shared TypeScript library
  (LLM client interface, fake, record/replay, Anthropic client, structured-output helper,
  hash-chained JSONL audit logger), docs/sources.md, docs/video-map.md.
