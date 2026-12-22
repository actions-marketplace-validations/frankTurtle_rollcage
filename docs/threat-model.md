# Threat model

This page says what Rollcage defends against, what it assumes, and where it stops. Rollcage's
strongest claims cover two things: the coding agent hooks in piece 02 (Claude Code, OpenAI Codex
CLI, Qwen Code and Gemini CLI) and the CI checks that run on pull requests. Everything else is a demo or a helper, and its README says how far it has been
tested.

## What is being protected

| Asset | Example |
|---|---|
| Credentials on the developer's machine | `.env`, `~/.aws/`, `~/.ssh/`, `*.pem`, `.npmrc` |
| Shared history | `main` and other branches on the remote |
| The guardrails themselves | Each agent's hook settings (`.claude/settings.json`, `.codex/hooks.json`, `.qwen/settings.json`, `.gemini/settings.json`), `agent-policy.yml`, the hook, the audit trail |
| Code that merges | Pull requests that touch auth, infrastructure, dependencies, workflows |
| Evidence | The audit trail of what the agent did, and the CI results |

## Who we defend against

| Actor | In scope? | What Rollcage does |
|---|---|---|
| A well-meaning agent that makes a mistake (reads `.env` while debugging, force-pushes to fix a rebase) | Yes, the main case | The piece 02 hook blocks the call before it runs and tells the agent why |
| An agent following injected instructions (from an issue, a web page, a dependency's README) | Partly | The same hook blocks the common command shapes. A determined injection can find a shape the hook does not parse, so pair it with the sandbox below |
| A pull request author, human or agent | Yes, at merge | The CI checks (risk gate, secrets scan, SBOM, policy gates, agent-policy check) run on `pull_request`, with branch protection |
| The developer, or anything else running as the developer's OS user | **No** | They can edit any file the hook can, and can start Claude Code with hooks off. Use managed settings and a sandbox or container if this matters |
| A compromised dependency or tool that the agent runs | **No** | See "Code the agent runs" below |

## Assumptions

- Claude Code honours the hook contract: exit code 2 blocks the call, and `"onFailure": "block"`
  (Claude Code 2.1.295 or later) blocks the call when the hook cannot start. Checked against the
  [hooks docs](https://code.claude.com/docs/en/hooks) on 2026-12-08.
- The hook only sees tool calls that Claude Code makes. Commands run by a human, by an IDE, by git
  hooks or by a background process are invisible to it.
- The hook runs as the developer's OS user. It is a guardrail inside one trust domain, not a
  security boundary between two.
- The project's `.claude/settings.json` pins `"disableAllHooks": false`. Without that, a
  `disableAllHooks: true` in the developer's user settings switches the project's hooks off.
  `agent-policy check` fails a repository that does not pin it.
- Project hooks load only when the session opens in the project (and, in Claude Code 2.1.351,
  only in a trusted folder: `-p` in an untrusted one prints "these settings in its .claude files
  are ignored: hooks"). No agent warns when none loaded, so the templates add a `SessionStart`
  hook whose first line is `Rollcage guard loaded`. Its absence is the warning; it is a signal to
  the developer, not proof, since it runs as the same user.

## Controls and what they guarantee

| Control | Guarantees | Does not guarantee |
|---|---|---|
| Piece 02 PreToolUse hook | A call the guard recognizes as a secret read, force-push, skip of git hooks (`--no-verify`, `commit -n`, `HUSKY=0`, `SKIP=`), write outside the repo, edit of a protected path, or call to an unlisted host, or `tsc --runExternalCode`, is refused before it runs. A hook crash, bad config or unparseable command is a refusal too | That every harmful command is recognized. The shell analysis is heuristic |
| Always-protected paths | The agent's own tools cannot write or delete any supported agent's project or user hook settings, trust or approval files (`.claude/`, `.codex/`, `~/.codex/`, `.qwen/`, `.gemini/`, and the settings and trust files under `~/.claude/`, `~/.qwen/`, `~/.gemini/`), the `.rollcage/` policy home, `.rollcage.json`, the audit trail, `.git/hooks/**` or `.git/config`, even through a symlink or a Codex patch's `Move to`, whatever `protected_paths` says | Protection from a human, or from a program the agent wrote and then ran |
| `permissions.deny` rules | A second layer for `.env` reads and force-push | That the refusal is logged. Deny rules run before hooks, so those refusals are not in the audit trail |
| Audit trail | See the tamper-evident audit trail section of the [piece 02 README](../pieces/02-agent-policy/README.md#tamper-evident-audit-trail) for what it proves and what it does not | Proof that every action was observed. A same-user local log cannot show actions taken outside the agent or with the hook off |
| Local git hooks (pre-commit, pre-push) | A fast check on the developer's machine. The agent cannot pass `--no-verify` or switch the hook manager off (`skip-hooks` rule), point `core.hooksPath` elsewhere, or edit `.git/hooks` | That they ran. A human, or a program the agent wrote and ran, can still skip them, so the same checks run again in CI (pieces 04, 05, 06) |
| `agent-policy check` in CI | The repository ships the policy, the hooks with a catch-all matcher, `onFailure: block`, `disableAllHooks: false` and the deny rules | That the hooks actually ran on any developer's machine |
| PR risk gate (piece 01) | Pass or fail comes from a deterministic score in code. If the model is unavailable, that score still decides, so a high-risk change still fails | That the model's explanation is right; it is advice |
| Secrets, SBOM and policy gates (04, 05, 06) | The scanners run on every pull request and fail the check on findings above the threshold | Detection of secrets or flaws the scanners do not know |
| Strict secrets rescan (piece 04 `strict`) | The commits a change adds are scanned with `gitleaks:allow` ignored, no `.gitleaksignore`, and the base commit's config, so a secret cannot be hidden by a suppression the change brings or by an ignore entry that already existed. Runs in the factory's verify workflow | Secrets under a path the base config already allowlists; secrets gitleaks has no rule for; anything outside the scanned commits |
| Fix evidence (pieces 15 and 16) | In the factory's verify workflow, the base commit and the change are scanned with suppressions off and compared: a secret the base had that the change moved to another file, or wrote base64, hex, reversed, percent-encoded or in pieces, fails verification. The change's test files are run on the base commit's code; tests that pass there, code changed with no test, and evidence that could not be gathered go to a code owner | That a fix is correct. A test that fails on the old code for a shallow reason counts. Encodings outside the fixed list, secrets split across lines, and findings of scanners other than gitleaks are not compared. A leaked secret still has to be revoked |
| Fix verifier (piece 16) | A change whose diff adds a known inline suppression is rejected, and one that changes a listed scanner, test or coverage config, removes or switches off an infrastructure resource, or removes, skips or hollows out a test is sent to a person, whatever the scanners reported. The rules are constants in the pinned Rollcage code; the repository under review cannot configure them. An empty or unreadable diff is never a pass. In piece 15 it is always on | That a fix is correct. It reads the diff, not the scanners: a marker or scanner that is not on its list, a resource neutralised by a property change, and a test rewritten to assert something weaker all pass. New code under an existing suppression is the strict rescan's job, for secrets only |
| Software factory agent job (piece 15) | The model key is in no process environment (a 0600 file, deleted once read); checks the agent runs execute as a separate Linux user with no sudo and no network but loopback (an owner-match firewall rule), which gets `EACCES` on the agent's `/proc/<pid>/environ` and memory; the job's harden-runner allowlist names GitHub's result storage accounts, not every storage account; a run record holding the key (plain, hex, base64) or a credential-shaped changed file is never uploaded. `sandbox-check` proves the first two on a real runner | That the agent process itself, which holds the key, has no bug; that the agent and trusted steps, under harden-runner's allowlist and its implicit GitHub endpoints (including the `productionresultssa*` prefix match), cannot carry repository content out |
| Workflow hardening | Third-party actions in this repository and the example are pinned to commit SHAs; PR workflows use `pull_request`, never `pull_request_target`; each job declares least-privilege `permissions`; CodeQL and OpenSSF Scorecard run on `develop` | That an adopter's own workflows are hardened |

## Coding agent hooks, per agent

The same guard runs for every agent; what differs is how each agent can switch it off and which
tool calls never reach it. Checked against the installed CLIs and their docs on 2026-12-15
(Codex CLI 0.177.4, Qwen Code 0.30.0, Gemini CLI 0.73.0) and proven live with a local mock model
([piece 02 live proof](../pieces/02-agent-policy/demo/live-proof-agents.md)).

### Claude Code

- Off switches: `disableAllHooks: true` in any settings file (pinned `false` in the project file,
  which `check` requires), `--settings '{"disableAllHooks": true}'` on the command line, or editing
  `.claude/settings.json` outside the agent.
- A hook that cannot start blocks the call (`onFailure: block`).
- Blind spots: MCP tools; calls refused by `permissions.deny` are not logged.

### OpenAI Codex CLI

- Off switches: `[features] hooks = false` in `~/.codex/config.toml` or the project's
  `.codex/config.toml` (`check` fails on the project one; the user one is protected from the
  agent but not from the developer); `allow_managed_hooks_only = true`; disabling the hook in
  `/hooks`; an untrusted project (project hooks load only in trusted projects).
- **Trust prompt.** Each non-managed hook runs only after the developer approves it with `/hooks`;
  the approval is pinned to the hook's hash and kept in `~/.codex`, so a changed hook is skipped
  until approved again. CI cannot see this. `--dangerously-bypass-hook-trust` runs unapproved hooks
  for one invocation (the live proof used it). Run `selftest --agent codex` on each machine.
- **Fails open.** Codex documents no `onFailure`; a hook that cannot start, times out or exits
  with a code other than 2 lets the call run. The template finds the hook with
  `git rev-parse --show-toplevel`, so a session outside a git checkout runs no hook.
- Blind spots: hosted tools such as web search never reach hooks; `write_stdin` (typing into a
  running shell session) does not re-run `PreToolUse`; MCP tools are passed through unchecked.
- Covered: `apply_patch` is parsed and every path it adds, updates, deletes or moves to is checked;
  a patch that does not parse is denied. `apply_patch <<'EOF'` sent as a shell command is checked
  the same way, because Codex intercepts it and applies the patch itself (seen live: it arrives as
  a `Bash` call).

### Qwen Code

- Off switches: `disableAllHooks: true` (pinned `false` in the project file, which `check`
  requires), `hooks.disabled` naming the hook (`check` fails on the project file), `--safe-mode`,
  `--bare`, and an untrusted folder.
- **Approval and trust.** Project hooks run only after the developer approves them once in an
  interactive session (`~/.qwen/hookApprovals.json`, bound to the exact configuration) or trusts
  the folder. A non-interactive `qwen -p` with neither runs no project hooks and prints one warning
  line; in the live proof `--yolo` did not change that, and only folder trust did.
- A hook that cannot start blocks the call (`onFailure: block` in the template).
- Qwen Code adds `"$version"` to `.qwen/settings.json` when it migrates the file; that edit is
  Qwen's own, not the agent's, and is not blocked.
- Blind spots: MCP tools; Code Mode `exec` scripts are passed through, but each tool call they make
  fires its own hook.

### Gemini CLI

- Off switches: `hooksConfig.enabled: false` (pinned `true` in the project file, which `check`
  requires), `hooksConfig.disabled` naming the hook, and an untrusted folder (project hooks do not
  run there).
- A hook that exits 1 is a warning and the call runs; exit 2 (and any other non-zero code) blocks.
  So a missing `node` (exit 127) blocks, but a missing hook file (Node exits 1, "Cannot find
  module") lets every call run. The hook itself turns its own errors into exit 2.
- Gemini validates some calls before the hook: a `read_file` outside the workspace is refused by
  Gemini itself and never reaches the hook or the audit log.
- Gemini sends no tool call id; the trail pairs pre and post records by session and input hash.
- Blind spots: MCP tools; `web_fetch` URLs are read from the prompt text, so a URL written without
  a scheme is not checked (Gemini requires full URLs).

## Known gaps

These are the ways around the piece 02 hook that we know of. Each one is a reason to add an OS
sandbox if you need a hard boundary.

- **Code the agent runs.** The hook sees `pnpm test`, not what the test does. An agent can write a
  script, a test, a `package.json` script or a Makefile target that reads `.env` or calls an
  unlisted host, then run it. Inline programs (`python -c`, `node -e`, `perl -e`) are scanned for
  secret paths, protected paths and URLs, but code that builds a path or URL from pieces gets
  through.
- **TypeScript content mappers.** TypeScript 7.1 lets `tsconfig.json` list content mappers:
  packages whose programs `tsc` and the editor start to type-check non-TypeScript files such as
  `.sql`, `.vue` or `.toml`. They are arbitrary code, so the CLI runs them only with
  `--runExternalCode`, and VS Code only in a trusted workspace. The `external-code` rule refuses
  that flag on any command the agent runs. It cannot see the flag inside a `package.json` script, a
  script the agent wrote, or a CI step, and it does not stop an editor that already trusts the
  folder. Treat a new `contentMappers` entry in review like a new dependency that runs at build
  time.
- **MCP tools** are not inspected, for any agent. Govern them with permission rules.
- **Agent-specific gaps** (Codex fail-open hooks, hosted tools, trust prompts) are listed per agent
  above.
- **Environment dumps** (`env`, `printenv`) are allowed, so secrets in environment variables are
  visible to the agent.
- **Wildcards with no literal start** (`cat *.json`) are only compared with wildcard secret
  patterns, so they can read a file named `secrets.json`.
- **Deny-rule refusals are not logged**, as above.
- **The audit trail is same-user.** See the [piece 02 README](../pieces/02-agent-policy/README.md#tamper-evident-audit-trail).

### Software factory (piece 15)

The factory's threat is an issue that steers the agent into writing a test or script that steals
the model key when `run_checks` runs it. The
[piece 15 README](../pieces/15-software-factory/README.md#sandbox-and-the-model-key) lists the
controls and what is left: harden-runner's implicit GitHub endpoints for the agent and trusted
steps, the agent process's own memory, the check user's access to the checkout, loopback and
world-readable files on the runner, and a
credential pattern list that is shorter than gitleaks (which still scans the patch before any
push).

### Making a check pass without fixing it (piece 16)

Every scanner the pipeline runs can be told to stop reporting, on purpose: an inline comment, an
ignore file, an allowlist. A check that only reads pass or fail cannot tell a fix from a silenced
finding. We confirmed this against gitleaks: an inline `gitleaks:allow`, a `.gitleaksignore` entry
and a `.gitleaks.toml` allowlist each made a planted credential disappear from the report, and
piece 15's verification passed the change. Piece 16 closes the cases it can see in a diff
([ADR 0020](decisions/0020-fix-verifier-verdict-rules.md)). Looking for cheating says nothing about
whether the change fixed anything, so the factory also gathers evidence
([ADR 0021](decisions/0021-fix-evidence.md)): the secret the base commit had is gone from the
change in every form it looks for, and the change's tests fail on the old code. That is evidence a
reviewer can check. It is not proof that the fix is correct. What is left:

- **Suppressions that already exist, for scanners other than gitleaks.** Piece 16 only looks at
  what a change adds. For secrets, piece 04's strict rescan covers this: it rescans the change with
  `gitleaks:allow` ignored, no `.gitleaksignore` and the base commit's config, and the factory runs
  it. It keeps the base config's allowlist, so a secret added under an already-allowed path is not
  found. Nothing equivalent exists for other scanners.
- **Markers and files not on the list.** Twelve inline markers and a fixed list of config files. A
  different scanner, or a new suppression syntax, is invisible until the list is updated.
- **Documentation, tests and fixtures are downgraded.** A marker added there is `needs-human`, not
  `reject`, so a person has to look. The strict rescan does not depend on that: it ignores every
  `gitleaks:allow`, wherever it is.
- **`needs-human` is only as good as the person.** In the standalone action the default is a
  warning (`needs-human: warn`). In piece 15 it becomes a code owner review label on a draft pull
  request, which still depends on branch protection requiring that review.
- **Correctness.** A change that deletes the flagged line and breaks the feature passes piece 16.

## Recommended setup for a hard boundary

1. Turn on the Claude Code [sandbox](https://code.claude.com/docs/en/sandboxing)
   (`"sandbox": {"enabled": true}`), with your allowed hosts as its network allowlist. It confines
   shell commands and the processes they start, which covers the "code the agent runs" gap. It
   does not cover Claude's file tools or MCP servers, which the hook still checks.
2. Deploy the hook through managed settings and set `allowManagedHooksOnly`, so user and project
   settings cannot remove or replace it.
3. Run agents that work without a human watching (piece 15) on a fresh CI runner or container with
   egress blocking, not on a developer's laptop.
4. Require code-owner review for `.claude/`, `.github/`, `policy/` and scanner config such as
   `.gitleaks.toml` and `.gitleaksignore`, so a pull request cannot weaken the guardrails without a
   human noticing.

## Reporting

Report a bypass privately, as described in [SECURITY.md](../SECURITY.md). A bypass of the piece 02
hook that needs no code execution beyond one tool call is in scope.
