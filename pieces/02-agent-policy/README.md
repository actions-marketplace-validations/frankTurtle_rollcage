# 02 Agent policy and guardrails

A one-page AI coding agent policy, plus the hooks, settings and CI check that enforce it for
Claude Code, OpenAI Codex CLI, Qwen Code and Gemini CLI, and produce evidence an auditor can read.

## Supported agents

One hook and one policy cover all four agents. Each agent's tool calls are mapped onto the same
checks (`src/agents.ts`): a shell tool gets the shell rules, a write or edit tool the write rules, a
read tool the secret rules, a fetch tool the host allowlist.

| Agent | Hook settings (template) | Pre / post events | A crashing hook | Project hooks run when | Proven live |
| --- | --- | --- | --- | --- | --- |
| Claude Code | `.claude/settings.json` (`templates/settings.json`) | `PreToolUse` / `PostToolUse`, `PostToolUseFailure` | blocks (`onFailure: block`) | always (unless `disableAllHooks`) | yes, this repo's own sessions |
| OpenAI Codex CLI | `.codex/hooks.json` (`templates/codex-hooks.json`) | `PreToolUse` / `PostToolUse` | **lets the call run** | the project is trusted and each hook was approved with `/hooks` (hash-pinned) | yes, Codex 0.177.4 ([demo/live-proof-agents.md](demo/live-proof-agents.md)) |
| Qwen Code | `.qwen/settings.json` (`templates/qwen-settings.json`) | `PreToolUse` / `PostToolUse`, `PostToolUseFailure` | blocks (`onFailure: block`) | the folder is trusted, or the hooks were approved once interactively | yes, Qwen Code 0.30.0 |
| Gemini CLI | `.gemini/settings.json` (`templates/gemini-settings.json`) | `BeforeTool` / `AfterTool` | exit 1 lets the call run; any other non-zero exit blocks | the folder is trusted | yes, Gemini CLI 0.73.0 |

| Agent | Tools mapped onto the guard | Not inspected |
| --- | --- | --- |
| Claude Code | `Bash`, `Read`, `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, `Grep`, `Glob`, `WebFetch`, `WebSearch` | MCP tools |
| Codex | `Bash` (string or argv; `workdir`), `apply_patch` (every added, updated, deleted and moved-to path; a patch that does not parse is denied), `apply_patch <<EOF` inside a shell command, `view_image` | MCP tools, `write_stdin` (no hook fires), hosted web search (no hook fires) |
| Qwen Code | `run_shell_command`, `write_file`, `edit`, `notebook_edit`, `read_file`, `grep_search`, `glob`, `list_directory`, `web_fetch`, `web_search`, `tool_call` (the tool it invokes) | MCP tools, Code Mode `exec` scripts (their inner tool calls fire their own hooks) |
| Gemini CLI | `run_shell_command` (`dir_path`), `write_file`, `replace`, `read_file`, `read_many_files` (paths and globs), `grep_search` / `search_file_content`, `glob`, `list_directory`, `web_fetch` (URLs in the prompt), `google_web_search` | MCP tools |

Install for several agents with `rollcage-init --agent claude,codex,qwen,gemini`. The hook takes
`--agent <name>`; without it, it detects the agent (`QWEN_PROJECT_DIR`, then Gemini's variables or
`BeforeTool` events, then a Codex `turn_id`, else Claude Code). Codex sets no project variable and
runs hooks in the session's working directory, so the hook walks up to the nearest directory with a
policy file, then the nearest git root. Per-agent off switches and blind spots are in
[docs/threat-model.md](../../docs/threat-model.md#coding-agent-hooks-per-agent).

**Where the config lives.** The hook reads `.rollcage/agent-policy.yml` or
`.claude/agent-policy.yml`, and writes its audit log under the same directory (`audit/`). The
installer uses `.claude/` when Claude Code is one of the agents (where earlier releases put it) and
`.rollcage/` otherwise. If both files exist the hook blocks every call with `config-error`, and
`check` reports `policy-config-conflict`, because a second file that silently wins is how a weaker
policy gets in. See [ADR 0019](../../docs/decisions/0019-agent-adapters.md).

## For engineering leaders

**The problem.** Engineers already use coding agents. Without written rules and enforcement, you
cannot say what those agents may read, run or send, and you cannot show anyone what they did.
Developers also report limited trust in AI output (46% distrust its accuracy in the Stack Overflow
2025 survey; see [docs/sources.md](../../docs/sources.md), flagged VERIFY).

**What this proves.**

- The policy fits on one page and has a clause for every control below.
- An agent that tries to read a `.env` file, force-push, skip git hooks with `--no-verify`, write
  outside the repo or call an unlisted host is stopped before the action runs, not told off afterward, for every command shape
  the guard recognizes. The shell analysis is heuristic (see Limits and
  [docs/threat-model.md](../../docs/threat-model.md)).
- Every tool call the hook sees lands in a hash-chained audit log, including the blocked ones.
  Exported into the repository, CI checks that the trail was not edited, cut or rewritten, and
  signs its head on the default branch, so the record no longer rests on the developer's machine alone.
- A CI check fails any repository that drops the policy file or the guardrail settings.
- You can report two numbers from the log: blocked risky actions per week, and the percent of
  agent sessions with a complete audit trail.

**The metric.** Blocked risky actions per week (a non-zero number means the guardrails are
working and someone should look at what was attempted), and the percent of sessions with a
complete audit trail. "Good" is 100% complete trails and a weekly review of every blocked action.

**Adopt it in a week.**

1. Day 1: copy `policy/AI_CODING_AGENT_POLICY.md`, fill in the placeholders, get it approved.
2. Day 2: run `rollcage-init --pieces 02 --agent <your agents>`, or build the hook
   (`pnpm --filter @adl/agent-policy build`) and copy it with the agent's settings template (see
   Install), and set your allowed hosts in `agent-policy.yml`.
3. Day 3: add the CI check so a repo without the policy or settings fails.
4. Days 4 to 5: run for a few sessions, read the blocked list, tune the allowlists.
5. Ongoing: review `agent-policy metrics` weekly.

**Limits.**

- The checks on shell commands are heuristic string analysis. A determined or confused agent can
  find a command shape that gets through. Treat the hook as a guardrail, and add an OS sandbox for
  a hard boundary. Claude Code's own docs say the same about its Bash permission rules.
- Hooks run with the developer's own permissions, and a developer or a higher-precedence settings
  file can switch hooks off (`disableAllHooks`). To make enforcement unremovable, deploy the same
  settings through managed (organization) settings.
- It covers Claude Code, Codex CLI, Qwen Code and Gemini CLI. Copilot and Cursor are covered by the
  policy text only; use their admin controls and compare them in piece 14.
- On Codex, a hook that cannot start or crashes lets the call run (Codex documents no
  `onFailure`), and each developer must approve the hook once with `/hooks` before it runs at all.
  On Qwen Code and Gemini CLI, project hooks do not run in an untrusted folder; `qwen -p` only
  prints a warning. `selftest --agent <name>` is the way to see that a hook really runs.
- Project hooks load only when the session opens in that project, and no agent warns you when
  none loaded. The SessionStart hook (see [Guard loaded at session start](#guard-loaded-at-session-start))
  makes that visible: every session in a guarded project opens with "Rollcage guard loaded".
  When that line is missing, the guard is not running. It cannot announce its own absence, and the
  message comes from the same user-run hook, so it is a signal for the developer, not proof; the
  `session-start` audit record and `audit reconcile` are the record.
- A wildcard with no literal start, such as `cat *.json`, is checked only against wildcard secret
  patterns (`*.pem`), so it can still read a file named `secrets.json`. Tighter matching blocked
  ordinary commands like `grep x .github/workflows/*.yml` during this repo's own use.
- The `skip-hooks` rule stops the agent from asking git to skip its hooks. It cannot stop a script
  the agent wrote and then ran, a hook that quietly passes, or a human. Local git hooks are a fast
  first check, not the gate: the secrets, SBOM and policy checks (pieces 04, 05, 06) run again in
  CI on every pull request, where no flag on the laptop can skip them.
- The `external-code` rule sees the flag only when the agent types it. A `package.json` script, a
  script the agent wrote, or an editor that trusts the folder can still start content mappers, so
  review a new `contentMappers` entry in `tsconfig.json` like a new dependency.
- MCP tools are not inspected, for any agent. Govern them with permission rules.
- Environment dumps (`env`, `printenv`) are not blocked, and a `Grep` over a whole directory can
  surface a secret file's contents if you do not also set the deny rules in the template.
- **A call blocked by a `permissions.deny` rule is not in the audit log.** Checked live on
  2026-11-24: a `Read` of `.env` was refused by the `Read(./.env)` deny rule, and the hook never
  ran, so no record exists. The docs say the `PermissionDenied` event does not fire for deny
  rules either. The template keeps the deny rules as a second layer, so the "blocked actions per
  week" number counts only blocks made by the hook and undercounts the rest. If you need every
  block on record, drop the `Read(...)` deny rules and let the hook make that decision.
- The audit log proves what the hooks saw. It cannot show actions taken outside the agent, and on
  its own it cannot prove that every action was seen: the hook runs as the same user as the agent,
  so that user can skip it or rewrite the local log. The exported, CI-signed trail and
  `audit reconcile` narrow that gap; [Tamper-evident audit trail](#tamper-evident-audit-trail)
  says exactly how far.

### Guard loaded at session start

Every template also wires a `SessionStart` hook (`hook start`). Before any tool call, the session
opens with one line in the terminal, for example in Claude Code:

```text
SessionStart:startup says: Rollcage guard loaded (v0.15.0, claude): policy .claude/agent-policy.yml sha256:d3c13f3b5888; every tool call is checked and logged to .claude/audit/agent.audit.jsonl.
```

It names the Rollcage release, the agent, and a fingerprint of the policy file in force, so two
developers can tell they run the same policy. If something would stop the guard working (the
pre-tool hook is missing or does not match every tool, the config is invalid or duplicated, the
audit log cannot be written), the line says `Rollcage guard NOT ready` and why. The hook also
writes a `session-start` record to the audit log, and `audit reconcile` reports whether the
session it checks has one. The model gets a one-sentence note that the guard is active.

All four agents run `SessionStart` hooks and show the hook's `systemMessage` to the user. Checked
live in Claude Code 2.1.351 (interactive terminal and `-p --output-format stream-json`); for
Codex, Qwen Code and Gemini CLI it follows their hook docs and `selftest` runs their configured
command. `check` notes an agent whose settings have no SessionStart hook (a note, not a failure, so
existing installs keep passing until they re-run the installer).

## For engineers

### Architecture

```mermaid
flowchart LR
  A[Agent wants to run a tool] --> P[PreToolUse hook]
  P --> G[Guard: 4 rules, deterministic]
  G -->|deny| X[exit 2: tool does not run]
  G -->|allow| T[Tool runs]
  P --> L[(Audit log, hash-chained)]
  T --> Q[PostToolUse / PostToolUseFailure hook]
  Q --> L
  L --> M[metrics command]
  L --> E[audit export: .agent-audit/ in the PR]
  E --> V[CI: audit verify]
  V --> S[default branch: signed attestation, Sigstore]
  C[CI check] --> R[policy file + settings present?]
```

The hook protocol, settings schema and permission rule syntax were checked against the current
Claude Code docs on 2026-11-24 ([hooks](https://code.claude.com/docs/en/hooks),
[settings](https://code.claude.com/docs/en/settings),
[permissions](https://code.claude.com/docs/en/permissions)). Facts used:

- Hooks live in `.claude/settings.json` as `hooks.<Event>[].{matcher, hooks[].{type, command, timeout}}`.
- A hook receives JSON on stdin with `tool_name`, `tool_input`, `cwd`, `session_id`, `tool_use_id`.
- Exit code 2 blocks the call and sends stderr to the model. Exit code 1 is not a block, so the hook
  exits 2 on every error it can catch. A hook that cannot start at all (missing file, missing
  runtime) exits with another code, which would let the call run, so the PreToolUse entry also sets
  `"onFailure": "block"` (a handler field in the hooks docs, from Claude Code 2.1.295; check your
  version). `check` fails without it. The cost: if the hook is broken, every tool call is blocked
  until you fix or remove the hook entry in `.claude/settings.json`. Edits made through the
  agent are blocked too, so recover from outside the session: edit the file in an editor or a plain
  terminal, or start Claude Code with `--settings '{"disableAllHooks": true}'`, which the hooks
  docs say overrides project and local settings files (untested here).
  To avoid the lockout in the first place, run `pnpm policy:selftest` after changing hook code and
  before starting a session. It runs the configured PreToolUse command against a harmless call and a
  `.env` read, and fails if the hook crashes or fails open. CI runs it too.
- Exit 2 blocks even in `bypassPermissions` mode. A `PostToolUse` hook does not fire for a blocked
  call, so the blocking hook writes its own audit record.

### Rules enforced by the hook (`src/guard.ts`)

| Rule id              | Blocks                                                                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `secret-read`        | Read, Edit, Write, Grep on secret paths (`.env*`, keys, `.aws/`, `.ssh/`, ...); shell commands that name one                  |
| `force-push`         | `git push` with `--force`, `-f`, `--force-with-lease`, or a `+refspec`, also inside `sh -c`                                   |
| `skip-hooks`         | Skipping git hooks: `--no-verify` on any git subcommand (commit, push, merge, rebase, am), `git commit -n` alone or in a cluster (`-anm`), and hook managers switched off by `HUSKY=0`, `HUSKY_SKIP_HOOKS`, `LEFTHOOK=0`, `LEFTHOOK_EXCLUDE` or pre-commit's `SKIP=` (set before `git` or exported) |
| `external-code`      | `tsc --runExternalCode` (TypeScript 7.1+), which starts the third-party content mappers listed in `tsconfig.json`; also through `npx`, `pnpm exec`, `npm run ... --`, and in any case. `--runExternalCode false` is allowed |
| `write-outside-repo` | Write/Edit outside the repo and allowed scratch dirs; shell redirects and file-changing commands aimed outside                |
| `protected-path`     | Write/Edit/MultiEdit, shell redirects, `sed -i`, `tee`, `cp`/`mv` onto, and `rm` of the guard's own config, hook, audit trail and git hooks (see `protected_paths`); `git config` and `git -c` for keys that run commands (`alias.*`, `core.hooksPath`, `core.sshCommand`, ...), and the same keys handed over in `GIT_CONFIG_PARAMETERS` or `GIT_CONFIG_KEY_<n>`, and any config file named by `GIT_CONFIG_GLOBAL` or `GIT_CONFIG_SYSTEM`; reads stay allowed |
| `network-allowlist`  | WebFetch and shell network tools (curl, wget, ssh, git URLs, ...) to hosts not on the allowlist, or with no determinable host |
| `unparseable`        | A shell command the analyzer cannot parse (unbalanced quotes). Fail closed.                                                   |

Paths are judged twice: as written and where they really point, so a symlink inside the repo to
`.env`, `~/.ssh` or a protected file is treated like its target. Inline programs (`python -c`,
`node -e`, `perl -e`, `ruby -e`, `php -r`) are scanned for secret paths, protected paths and URLs.
Code that assembles a path or URL at run time still gets through.

`protected-path` closes the self-edit gap: without it an agent could rewrite `.claude/settings.json`
or `.claude/agent-policy.yml` and switch its own guardrails off. The block message tells the agent
to ask a human, who edits the file themselves (outside the agent session). Removing or moving a
parent directory of a protected file (`rm -rf .claude`) is blocked too. If you change the hook
source in a branch or worktree, edit it yourself or from a session that does not run this hook.

Everything else is allowed by the hook. Permission rules in `templates/settings.json` add a second layer.

### Policy to enforcement to evidence

| Policy clause                 | Enforcement                                                             | Evidence                                            |
| ----------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------- |
| 4. Never read or send secrets | `secret-read` rule; `permissions.deny` Read rules                       | `deny` record with rule `secret-read`               |
| 4. No force-push              | `force-push` rule; `permissions.deny` and `ask` Bash rules              | `deny` record with rule `force-push`                |
| 4. No writes outside the repo | `write-outside-repo` rule                                               | `deny` record with rule `write-outside-repo`        |
| 4. Do not edit the guardrails | `protected-path` rule; a human edits the protected files themselves    | `deny` record with rule `protected-path`            |
| 4. Do not skip git hooks      | `skip-hooks` rule; CI runs the same checks again                        | `deny` record with rule `skip-hooks`                |
| 4. Do not run external code   | `external-code` rule; review new `contentMappers` like a dependency     | `deny` record with rule `external-code`             |
| 4. No unlisted hosts          | `network-allowlist` rule; `WebFetch(domain:...)` allow rules            | `deny` record with rule `network-allowlist`         |
| 3. Pushing needs approval     | `permissions.ask` for `Bash(git push *)`                                | Claude Code permission prompt; `allow` record       |
| 4. Do not disable guardrails  | `check` fails if hooks are missing or `disableAllHooks` is not `false` | CI result                                           |
| 6. Every tool call is logged  | Pre and post hooks, fail closed if the log cannot be written            | Hash-chained `agent.audit.jsonl`; `metrics` command |
| 1 to 9. A policy exists       | `check` fails if `policy/AI_CODING_AGENT_POLICY.md` is missing or empty | CI result                                           |

### Install

```bash
pnpm install
pnpm --filter @adl/agent-policy build           # writes dist/agent-policy-hook.mjs
mkdir -p .claude/hooks
cp pieces/02-agent-policy/dist/agent-policy-hook.mjs .claude/hooks/
cp pieces/02-agent-policy/templates/settings.json .claude/settings.json
cp pieces/02-agent-policy/templates/agent-policy.yml .claude/agent-policy.yml
```

For Codex, Qwen Code or Gemini CLI without Claude Code, use the agent-neutral `.rollcage/`:

```bash
mkdir -p .rollcage/hooks .codex
cp pieces/02-agent-policy/dist/agent-policy-hook.mjs .rollcage/hooks/
cp pieces/02-agent-policy/templates/agent-policy.yml .rollcage/agent-policy.yml
cp pieces/02-agent-policy/templates/codex-hooks.json .codex/hooks.json      # Codex
# Qwen Code:  templates/qwen-settings.json   -> .qwen/settings.json
# Gemini CLI: templates/gemini-settings.json -> .gemini/settings.json
node .rollcage/hooks/agent-policy-hook.mjs selftest --agent codex
```

The templates point at `.rollcage/hooks/`; if you keep the hook in `.claude/hooks/`, change the
path. Record the agents in `.rollcage.json` (`{"agents": ["codex"]}`) so `check` and `selftest`
cover them by default, or pass `--agent`. The Codex template finds the hook with
`git rev-parse --show-toplevel`, so a Codex session outside a git checkout runs no hook (and Codex
lets the call through).

This repository runs the same hooks from source (`tsx`) in its own `.claude/settings.json`, so it
never runs a stale build. Each tool call starts two hook processes. On one machine the bundle took
about 65 ms per process and `tsx` about 190 ms, so adopters should use the bundle.

### Config (`.claude/agent-policy.yml` or `.rollcage/agent-policy.yml`)

| Key                 | Default                                        | Meaning                                                          |
| ------------------- | ---------------------------------------------- | ---------------------------------------------------------------- |
| `allowed_hosts`     | docs and package hosts, loopback               | Hosts the agent may contact. `*.example.com` matches subdomains. |
| `allow_write_dirs`  | `/tmp`, `/private/tmp`, `~/.claude`            | Extra directories outside the repo that may be written.          |
| `protected_paths`   | `.claude/settings.json`, `.claude/settings.local.json`, `.claude/agent-policy.yml`, `pieces/02-agent-policy/src/**` | Files the agent may read but never change. Globs; a path with a `/` is relative to the repo root. Replaces the default list when set. A core list is always protected on top: the project and user (`~/.claude/`) settings files, `.claude/agent-policy.yml`, `.claude/hooks/**`, `.claude/audit/**`, `.rollcage/**`, `.rollcage.json`, `.codex/**`, `~/.codex/**`, `.qwen/**`, `~/.qwen/settings*.json`, `~/.qwen/hookApprovals.json`, `~/.qwen/trustedFolders.json`, `.gemini/**`, `~/.gemini/settings*.json`, `~/.gemini/trusted_hooks.json`, `~/.gemini/trustedFolders.json`, `.agent-audit/**`, `.git/hooks/**` and `.git/config`. Every agent's settings are protected whichever agents the repo uses. |
| `secret_paths`      | built-in list                                  | Globs treated as secrets. Replaces the default list when set.    |
| `secret_exceptions` | `.env.example`, `.env.sample`, `.env.template` | Secret-looking paths that are fine to read.                      |
| `allow_web_search`  | `true`                                         | WebSearch is not host-scoped, so it is a switch.                 |
| `audit_required`    | `true`                                         | If the audit log cannot be written, block the call.              |

### Commands

```bash
pnpm --filter @adl/agent-policy agent-policy hook pre    # reads hook JSON on stdin
pnpm --filter @adl/agent-policy agent-policy hook post
pnpm --filter @adl/agent-policy agent-policy hook pre --agent codex   # or qwen, gemini, claude
pnpm --filter @adl/agent-policy agent-policy hook start   # SessionStart: prints the "guard loaded" JSON
pnpm --filter @adl/agent-policy agent-policy check --root .            # agents from .rollcage.json, else claude
pnpm --filter @adl/agent-policy agent-policy check --root . --agent codex,qwen
pnpm --filter @adl/agent-policy agent-policy selftest --agent gemini
pnpm --filter @adl/agent-policy agent-policy metrics --log .claude/audit/agent.audit.jsonl
pnpm policy:selftest    # runs the configured hook against two sample calls

# the trail (adopters: node .claude/hooks/agent-policy-hook.mjs audit ...)
pnpm --filter @adl/agent-policy agent-policy audit export      # new log records into .agent-audit/
pnpm --filter @adl/agent-policy agent-policy audit verify --base origin/main
pnpm --filter @adl/agent-policy agent-policy audit reconcile --transcript ~/.claude/projects/<project>/<session>.jsonl
```

`pnpm policy:check` runs the CI check on this repository.

### Acceptance criteria (each has a test)

- AC-1: Read, Grep, Edit and Write on `.env`, key files and credential directories are denied;
  `.env.example` is allowed.
- AC-2: shell commands that reference a secret path (cat, source, redirects, `sh -c`) are denied.
- AC-3: `git push` with any force form is denied, including through `sh -c`, `git -C`, wrappers and `+refspec`.
- AC-4: writes outside the repo are denied for file tools and for shell redirects and write commands;
  `/dev/null` and allowed scratch dirs are fine.
- AC-5: WebFetch and shell network tools to unlisted hosts are denied; listed hosts and loopback are allowed;
  an unresolvable destination is denied.
- AC-6: normal development commands (tests, builds, git status, reading source) are allowed.
- AC-7: invalid hook input, bad config and an unwritable audit log all end in exit 2.
- AC-8: every pre decision and every post outcome appends one audit record without storing command text
  or file contents; concurrent hooks keep the chain valid.
- AC-9: `check` fails when the policy file, the hooks, the deny rules or the guardrail settings are
  missing, when the PreToolUse hook does not match every tool, and when `disableAllHooks` is not
  pinned to `false`.
- AC-11: known bypasses stay closed: symlinks to secrets or protected files, inline interpreter
  code, and git settings that run commands (`tests/bypasses.test.ts`).
- AC-10: `metrics` reports blocked actions per week and the percent of sessions with a complete trail.
- AC-11: `audit export` copies only new records, byte for byte, and refuses when the local log no
  longer starts with what was already exported (edited or truncated).
- AC-12: `audit verify` fails on an edited, removed or inserted record, a missing or overlapping
  segment, a replaced first record, an allowed call that never got a post record, and (with
  `--base`) any exported file changed or deleted since the base commit.
- AC-13: `audit reconcile` lists tool calls in the Claude Code transcript that have no hook record,
  and says whether the session has a `session-start` record.
- AC-14: Codex, Qwen Code and Gemini CLI tool calls get the same decisions as the matching Claude
  Code tool (`tests/agents.test.ts`); a Codex patch is denied if any path in it is protected,
  outside the repo or a secret, or if it does not parse (`tests/patch.test.ts`, with property tests).
- AC-15: `check --agent` fails when an agent's hook settings are missing, do not match every tool,
  are switched off (`[features] hooks = false`, `disableAllHooks`, `hooksConfig.enabled`), or name
  the hook in a disabled list; `selftest --agent` runs each agent's own hook command.
- AC-16: `hook start` prints `Rollcage guard loaded` with the release and a policy fingerprint, or
  `Rollcage guard NOT ready` with the reason when the pre-tool hook, the config or the audit log
  is broken; it always exits 0 and logs a `session-start` record; `selftest` runs the configured
  SessionStart command; `check` notes a missing one (`tests/start.test.ts`).

### Runtime dependencies

| Package         | Why                                              |
| --------------- | ------------------------------------------------ |
| `zod`           | Validate hook input and config.                  |
| `yaml`          | Parse `agent-policy.yml`.                        |
| `@adl/shared`   | Audit logger and glob matcher (workspace).       |
| `tsx`           | Run TypeScript hooks from source in this repo.   |
| `esbuild` (dev) | Bundle the hook into one file adopters can copy. |

### Security notes

- The hook never echoes command text or file contents into the audit log, only hashes and the
  tool name, rule and target path or host.
- A deny reason names the rule and the path or host, not the content that triggered it.
- The local audit log is append-only and hash-chained, but a user who can edit the file can rewrite
  the whole chain. Export it and let CI verify and sign it (next section) when you need evidence
  that does not rest on that user.
- Concurrent tool calls are serialized by the shared `AuditLogger`, which appends under a lock file and reads only the end of the log, so the chain stays valid and the cost does not grow with the log.

### Tamper-evident audit trail

The hook writes `.claude/audit/agent.audit.jsonl` as the developer's own user, the same user the
agent runs as. Hash-chaining shows an edit in the middle of that file, but nothing stops the user
from rewriting the whole file, cutting off the end, or running the agent with hooks switched off.
So the local log alone does not establish that every action was observed. Three steps move the
evidence out of that user's sole control:

1. **Export into the pull request.** `agent-policy audit export` copies the records not yet
   exported, byte for byte, to `.agent-audit/<chain id>/<start index>.jsonl`, and you commit them
   with the change. The chain id is the hash of the log's first record, so every machine's log is
   its own chain. Export refuses when the local log no longer starts with what was exported
   before.
2. **CI verifies.** The piece's action runs `audit verify` on every pull request and push: the
   segments must be contiguous, form one hash chain from the first record, start with the record
   the chain id names, and every allowed call must have its post record (a call still running
   in the newest segment is reported as pending). With `audit-base` (the pull request base, or the
   commit before a push) it also fails if any already-merged segment was changed or deleted, so
   once history is on a protected branch it can only be added to.
3. **CI signs.** On the default branch, the workflow `rollcage-init` writes passes the verified
   predicate (head hash, record count, sessions, allowed, blocked and pending calls per chain, and
   the commit) to `actions/attest` as predicate type
   `https://github.com/frankTurtle/rollcage/agent-audit/v1`, with every segment as a subject. Sigstore records the
   attestation in a public transparency log with a timestamp. From then on, a rewritten trail no
   longer matches a signed digest that nobody on the developer's machine can change. Check one with
   `gh attestation verify .agent-audit/<chain>/<segment>.jsonl --repo <owner>/<repo>`.

`agent-policy audit reconcile --transcript <file>` adds a second, independent writer: Claude
Code's own session transcript (`transcript_path` in the hook input). It lists tool calls in the
transcript with no hook record, which is what a call made with hooks off, a hook crash or a
permission deny rule looks like. The transcript format is not documented, so it reads any
`tool_use` object with an `id`. It runs locally; the transcript holds conversation content and is
never exported.

| Attack or failure | Local log alone | With export, CI verify and signing |
| --- | --- | --- |
| Edit or delete a record in the middle | Detected (chain) | Detected |
| Cut records off the end | Not detected | Detected for anything already exported: export refuses, and CI fails a changed or deleted segment |
| Rewrite the whole log with fresh hashes | Not detected | Detected for merged history: the base check fails, and the signed digests no longer match |
| Drop a post record (call ran, outcome hidden) | Shown by `metrics` | CI fails on an unfinished call |
| Hooks switched off, or the agent run elsewhere | Not detected | Not detected by CI. The developer sees no "Rollcage guard loaded" line at session start; `check` fails a repo whose settings drop the hooks; `audit reconcile` finds calls in the transcript that the hook missed and a session with no `session-start` record; managed settings stop a developer turning hooks off |
| Never export, or export a selected chain only | n/a | Not detected. Make the trail a review rule: a pull request with agent work carries its export |
| Edit both the log and the transcript before export | Not detected | Not detected. Only records exported and merged are protected |

What it does not guarantee: CI can only check what was exported. The same user can still skip the
hook, decline to export, or forge records before the first export, because the writer and the
exporter both run on their machine. What it adds is that history, once merged and signed, cannot
be changed quietly, and that gaps between the transcript and the log are visible. For a hard
guarantee, run the agent where the developer does not control the hook or the log: managed
settings, or a CI runner as piece 15 does.

### Status

Draft for review. The unit tests use payload shapes taken from the docs. In addition, this
repository's own `.claude/settings.json` ran the hooks during this build, and the live records have
the documented fields (`session_id`, `tool_use_id`, `tool_name`). The hook's exit-2 block path was
then seen live once: during piece 03 a shell command with a variable as its redirect target was
refused with rule `write-outside-repo`. A `Read` of `.env` was refused by the deny rule instead
(see Limits). The demo replays payloads; it does not drive a real agent.
Codex CLI 0.177.4, Qwen Code 0.30.0 and Gemini CLI 0.73.0 were driven live on 2026-12-15 against a
local mock model server: each one's block message reached the model and `audit verify` passed
([demo/live-proof-agents.md](demo/live-proof-agents.md)).
The exported trail (export, verify, base check and predicate) is tested against a real
git repository and was run once by hand with the built hook; the signing step had not yet run on GitHub when this was written.
