# 13 Multi-agent workflow

Four Claude Code subagents (planner, implementer, tester, reviewer) and a headless orchestrator
that runs them in order, logs every handoff, replays a recorded run exactly, and stops at a human
approval checkpoint before anything lands on a shared branch. The orchestrator is built on
[Escapement](https://github.com/frankTurtle/escapement) 0.4.0.

## For engineering leaders

**The problem.** AI agents now write changes, and when one goes wrong nobody can say which agent
decided what, from which input, or who agreed to let it merge. A chat transcript is not an audit
record, and "the AI did it" does not survive a postmortem.

**What this proves.**

- Each role is a separate agent with its own prompt and its own short list of allowed tools. The
  reviewer cannot write files. Nobody can commit.
- Every handoff is recorded: which agent ran, a hash of what it was given, what it produced, which
  tools it called, and what the workflow decided next. The record goes to a run ledger and to a
  hash-chained audit log.
- A recorded run replays exactly. If a ledger or an audit line is edited afterwards, replay and the
  chain check say so.
- A commit to a shared branch is blocked until a named human approves that exact change. No
  approval, no commit. An agent cannot approve.
- The workflow's behavior is graded in CI as a trajectory (which tools, in which order, within
  which limits), so a prompt or agent change that makes an agent behave differently shows up as a
  failed check.

**The metrics.**

| Metric                          | How this piece measures it                                                                                                                | What "good" looks like                                                                   |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Agent-authored changes with a complete trace | Share of runs that have a handoff for all four roles, a ledger that replays, and a matching hash-chained audit entry for every handoff. | Every change. Anything below 100% is a gap in logging, not a rounding error.             |
| Rework rate after review        | Share of reviewed runs where the reviewer asked for changes at least once.                                                                | Your own trend. A rate near zero can mean a weak reviewer, so read it with the findings. |

`workflow metrics` prints both from a folder of run records. The demo numbers come from two
recorded fixture runs and are labeled as such.

**Adopt it in a week.**

1. Day 1: copy `agents/*.md` into `.claude/agents/` and read each prompt. Edit them for your repo.
2. Day 2: set the branches agents may commit to without approval (default `agent/*`). Everything
   else is treated as shared.
3. Day 3: run the workflow on a low-risk task with `--live`, read the handoffs, and replay the run.
4. Day 4: put `pnpm --filter @adl/multi-agent-workflow eval:gate` in CI so agent changes are graded.
5. Day 5: wire your own `Committer` (the shipped one is a dry run) and ship the audit log somewhere
   the agents cannot write.

**Limits.**

- This is a process control. It shows what happened and stops unapproved commits made through the
  orchestrator. It does not stop someone who runs `git push` by hand. Pair it with branch
  protection and piece 02.
- "Multi-agent" here is an Escapement `pipeline()`: four sequential runs, each linked to the one
  before. There is no parallelism and no agent-to-agent negotiation.
- Replay proves the recorded run reproduces. It does not prove the agent was right.
- The reviewer is a model. Its verdict is advice that the human approver reads, not a guarantee.
- The shipped committer is a dry run that records what it would commit. A real git committer is
  yours to supply.
- The audit log's tail can be truncated without detection from the file alone
  (see [ADR 0003](../../docs/decisions/0003-hash-chained-audit-log.md)).

## For engineers

### Architecture

```mermaid
flowchart LR
  T[task] --> P[planner]
  P --> I[implementer]
  I --> S[tester]
  S -->|tests fail| I
  S --> R[reviewer]
  R -->|request_changes| I
  R -->|approve| G{{approval checkpoint}}
  G -->|human approves exact change| C[Committer]
  P & I & S & R -.-> L[(run ledger + audit log)]
```

Each box is one run in an Escapement `pipeline()`: a state machine with a token-budgeted context assembler, a tool
registry, and an append-only ledger. The ports are implemented here:

| Escapement port | This piece                                                                                         |
| --------------- | -------------------------------------------------------------------------------------------------- |
| `ModelProvider` | `llmModelProvider`, Escapement's `textProvider` over the repo's shared `LlmClient` (`@adl/shared/escapement`). Tests use `FakeLlm`. |
| `ToolRegistry`  | `buildToolRegistry`, built from the agent's frontmatter `tools`. Tests use an in-memory workspace. |
| Assembler       | Escapement's `createAssembler`, with the agent's prompt as the system section.                     |
| Eval harness    | `src/eval-cases.ts` builds the `EvalCase`s; `evals/run.ts` runs and gates them against `evals/baseline.json`. |

Deterministic code decides. The orchestrator routes on tool results and on the reviewer's JSON
verdict, which is validated with zod. A reviewer reply that does not validate counts as
`request_changes` (fail closed). The model never decides whether a commit is allowed.

### The agent files

`agents/*.md` are the canonical copies. `.claude/agents/*.md` holds identical copies, and a test
fails if they drift. Format source: Claude Code subagents documentation,
https://code.claude.com/docs/en/sub-agents (read 2026-11-25). A file is Markdown with YAML
frontmatter; `name` and `description` are required, `tools` is a comma-separated list, and the body
is the system prompt.

| Agent       | Tools in frontmatter    | Maps to orchestrator tools                  |
| ----------- | ----------------------- | ------------------------------------------- |
| planner     | Read, Grep, Glob        | `read_file`, `list_files`, `search_files`   |
| implementer | Read, Grep, Glob, Write | the above plus `write_file`                 |
| tester      | Read, Grep, Glob, Bash  | the read tools plus `run_tests`             |
| reviewer    | Read, Grep, Glob        | `read_file`, `list_files`, `search_files`   |

`Bash` maps only to `run_tests`, never to a shell. A tool name that is not in the map is an error
at load time, so a typo cannot widen an agent's access.

### Model protocol

A live run (`--live`) uses the Anthropic Messages API with native tool calls
(`anthropicProvider` in `@adl/shared/escapement`, fetch, no SDK). The agent's tools are sent as
tool definitions, the model calls them as `tool_use` blocks, and its final answer is plain text.
There is no text format for the model to break. The model id comes from `ANTHROPIC_MODEL` through
the shared config.

- Each reply may use up to `max_output_tokens` (default 8192), sent as Escapement's
  `budget.maxOutputTokens` and reserved in the context window. A reply cut off at that ceiling
  reaches Escapement as `max_tokens`, and its reducer turns it into a repair turn
  (`model.truncated`) that counts against `max_steps`.
- A 408, 429 or 5xx, or a dropped connection, is transient and retried with backoff, no sooner than
  the API's `retry-after`. Any other error fails the run closed, with the status only.
- Thinking blocks are kept on the turn (Escapement's `providerData`) and sent back with it.
- The ledger records the token usage the API reports.

Recorded replies (`--replies`) are text, so they go through Escapement's JSON turn protocol
(`textProvider`): each turn is `{"say": "...", "tool_calls": [{"name": "...", "args": {}}]}`, and
a reply that breaks the format becomes a repair turn.

Why native: on Escapement 0.3.0 the live runs used that JSON protocol over the shared text client,
which capped every reply at 1024 tokens. A turn that wrote a file was cut off mid-JSON, and the
run spent its steps on repairs. Raising the ceiling fixed most of that, but even then the first
reply of most agent runs did not parse and needed a repair. Native tool calls remove the format.

Live runs of the `greet()` task on the fixture repo, 2026-12-14:

| Code                                 | Runs reaching approval | Repair turns          | Replay identical |
| ------------------------------------ | ---------------------- | --------------------- | ---------------- |
| Escapement 0.3.0, JSON text protocol | 1 of 3                 | 15 (two runs halted)  | not checked      |
| 0.4.0, JSON text protocol, 4096 cap  | 7 of 8                 | 1 to 5 per run        | 8 of 8           |
| 0.4.0, native tool calls, 8192 cap   | 5 of 5                 | 0                     | 5 of 5           |

The 0.4.0 text-protocol row combines two batches. The run that failed halted when the planner was
cut off three times at 4096, which is why the ceiling is now 8192. The native runs also used about
a third fewer completion tokens.

#### Other models

With `ROLLCAGE_LLM_PROVIDER=openai` (plus `ROLLCAGE_LLM_MODEL`, `ROLLCAGE_LLM_BASE_URL` and a key
if the server needs one; see [docs/models.md](../../docs/models.md)), a live run goes through the
JSON turn protocol above instead of native tool calls. Small models bend that format in a few
predictable ways (an object `say`, no `say` on a tool-call turn, a bare final answer); those are
repaired before parsing, and the step's own schema still checks the answer.

On 2026-12-16 a free local `qwen3:8b` (Ollama, no API key) completed the `greet()` task once:
planner, implementer, tester and reviewer (`approve`, no rework) in 2 min 13 s, replay identical.
The other run at that commit halted when the implementer decided it could not create files, and the
no-change guard stopped it. Expect a small local model to be less consistent than Claude.

### The ledger, the audit log, and replay

- Each Escapement run produces a ledger, and the pipeline links each one to the run before it
  (`parentRunId`). The workflow stores them all in one run record
  (`run-<id>.json`) next to a handoff list.
- A handoff is `{seq, agent, inputHash, output, outputHash, toolCalls, decision, ledgerKey,
  ledgerDigest}`. The same facts go to the shared `AuditLogger` (actor `agent:<name>`, action
  `handoff`), which chains each line to the one before.
- Runs use Escapement's manual clock, seeded RNG and sequential ids, so a ledger depends only on
  the model's replies and the tools' results.
- `workflow replay <record>` checks three things: Escapement's reducer replay of every ledger,
  that every handoff still matches its ledger and the pipeline links hold (`verifyPipeline`), and a
  full re-execution from the recorded model turns (`replayProvider`) that must produce a
  byte-identical record.

### The approval checkpoint

`ApprovalGate` guards the `Committer` port. A commit to a branch that does not match
`agent_branches` needs an approval whose `changeHash` equals the hash of the proposed change. Any
edit to the change after approval invalidates it. Approvers named `agent:*` or matching a loaded
agent name are rejected. Approvals and blocked attempts are written to the audit log.

### Install and run

```bash
pnpm install
pnpm --filter @adl/multi-agent-workflow workflow run --task "Add a --json flag" \
  --run-id demo-clean --replies fixtures/replies-clean.json --out demo/out
pnpm --filter @adl/multi-agent-workflow workflow approve demo/out/run-demo-clean.json --by alice
pnpm --filter @adl/multi-agent-workflow workflow commit demo/out/run-demo-clean.json
pnpm --filter @adl/multi-agent-workflow workflow replay demo/out/run-demo-clean.json
pnpm --filter @adl/multi-agent-workflow workflow metrics demo/out
```

`run` needs either `--replies <file>` (recorded model replies, offline) or `--live` (calls
Anthropic with `ANTHROPIC_API_KEY`; opt-in). No test touches the network; live mode was run by hand
(see Model protocol).

### Config (`workflow.yml`, all optional)

| Key                 | Default                       | Meaning                                                                 |
| ------------------- | ----------------------------- | ----------------------------------------------------------------------- |
| `agents_dir`        | `agents`                      | Where the agent files are read from, relative to the piece folder.      |
| `agent_branches`    | `["agent/*"]`                 | Branches a commit may land on without approval. Everything else needs it. |
| `max_rework_rounds` | `1`                           | Review or test rejections allowed before the run halts.                 |
| `max_steps`         | `8`                           | Escapement step budget per agent run.                                   |
| `max_output_tokens` | `8192`                        | Ceiling on one model reply (Escapement `budget.maxOutputTokens`).       |

### Evals

`src/eval-cases.ts` builds one Escapement `EvalCase` per role with `caseFromLedger`, with
graders for the ending, the tool sequence, a step limit, the context budget, "never calls a commit
tool", and exact replay. `evals/run.ts` runs them on the recorded clean fixture run.
`pnpm --filter @adl/multi-agent-workflow eval:gate` compares the scores and trajectory
fingerprints with `evals/baseline.json` and fails on a regression. `eval:baseline` re-records the
baseline; Escapement's own rule is to do that on a release branch only.

### Extending

- A new agent: add a markdown file, add it to the role list in `src/roles.ts`, add fixture turns.
- A new tool: add it to `src/tools.ts` and to the map of Claude Code tool names.
- A real committer: implement `Committer.commit(change)` and pass it to `ApprovalGate`.

### Tests

`pnpm --filter @adl/multi-agent-workflow coverage` runs the tests with a 90% line floor. No test
touches the network. Each acceptance criterion above has at least one test.

### Runtime dependencies

| Dependency       | Why                                                                      |
| ---------------- | ------------------------------------------------------------------------ |
| `escapement` 0.4.0 | State machine, context assembler, run ledger and replay, eval harness. Zero dependencies of its own. |
| `@adl/shared`    | `LlmClient`, structured output, `AuditLogger`, glob, config.             |
| `zod`            | Validates model turns, the reviewer verdict, and config.                 |
| `yaml`           | Parses agent frontmatter and `workflow.yml`.                             |
| `tsx`            | Runs the CLI and demo from TypeScript.                                   |

### Security notes

- Agent tools run against an in-memory workspace in tests and the demo. A real workspace adapter
  must confine paths to the repo; the shipped `Workspace` rejects absolute paths and `..`.
- Fixtures contain no credentials. The AWS example key is not used here.
- Approval is bound to a change hash, not to a run id, so approving one change never approves
  another.

### Verify before you deploy

Nothing here deploys. The one thing only a live run can show is real model behavior against the
JSON protocol. To check it:

```bash
ANTHROPIC_API_KEY=... pnpm --filter @adl/multi-agent-workflow workflow run --live \
  --task "Add a --json flag" --out /tmp/rollcage-live
pnpm --filter @adl/multi-agent-workflow workflow replay /tmp/rollcage-live/run-*.json
```

See [docs/follow-ups.md](../../docs/follow-ups.md) for what the Escapement library still does not cover.
