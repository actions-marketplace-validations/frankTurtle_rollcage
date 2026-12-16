# 0019. One guard for every coding agent, through per-agent adapters

Status: accepted.

Piece 02's hook only understood Claude Code. OpenAI Codex CLI, Qwen Code and Gemini CLI all have
pre-tool hooks with nearly the same protocol (JSON on stdin, exit 2 blocks), but different tool
names, argument names and settings files. Teams use more than one of them.

We keep the guard (`src/guard.ts`) as it is, written against Claude Code's tool shapes, and add an
adapter (`src/agents.ts`) that maps each agent's tool call onto those shapes: a shell tool becomes
`Bash`, a write or edit tool becomes `Write` or `Edit` with the right path field, a read tool
becomes `Read`, a fetch tool becomes `WebFetch`. A call that maps to several checks (a Codex patch,
Gemini's `read_many_files`) is allowed only if every one passes. A tool with no mapping is passed
through unchanged, so it gets today's behaviour for unknown tools. One policy file, one audit log
format and one set of tests then cover all four agents, and a rule added to the guard applies to
all of them at once.

Codex's `apply_patch` carries a whole patch in one argument. We parse the full patch grammar
(`src/patch.ts`) rather than grep for headers, and deny any patch that does not parse, so the guard
never half-checks a patch Codex would apply. Markers are matched on the trimmed line, so a
whitespace difference between our parser and Codex's can only make us check more paths, not fewer.
Codex also intercepts `apply_patch <<'EOF'` sent as a shell command (seen live: it arrives as a
`Bash` call); the guard's shell rules treat `apply_patch` as a write command and check that patch too.

The policy file may live in `.rollcage/agent-policy.yml` (agent-neutral) or
`.claude/agent-policy.yml` (where earlier releases put it). If both exist the hook blocks every
call. Picking one silently would let a second, weaker file take effect without anyone noticing; a
loud failure that `check` names (`policy-config-conflict`) is cheaper. The installer uses `.claude/`
when Claude Code is one of the agents, so existing repositories do not move, and `.rollcage/`
otherwise. The audit log sits in the same directory.

`check` and `selftest` need to know which agents a repository uses. They read `--agent`, else the
`agents` list the installer writes to `.rollcage.json`, else Claude Code. Inferring the list from
which settings files exist would let a pull request that deletes `.codex/hooks.json` also delete
the check for it, so the list is explicit and `.rollcage.json` is a protected path.

Alternatives considered:

- A separate guard per agent. Simple per agent, but four copies of the rules drift, and a fix to
  one bypass would have to be made four times.
- Rewrite the guard around neutral operations (`shell`, `write`, `read`, `fetch`). Cleaner in the
  long run, but it rewrites the most-tested file in the repository for no change in behaviour.
  The adapter gives the same result with the guard untouched; the neutral model can come later.
- Detect the agent only from the payload. The payloads overlap (Qwen Code and Gemini CLI also set
  `CLAUDE_PROJECT_DIR`), so the templates pass `--agent` explicitly and detection is the fallback.

Limits, stated in the piece README and the threat model: each agent decides when project hooks run
at all (Codex's per-hook approval, Qwen Code's approval or folder trust, Gemini CLI's folder trust),
and CI cannot see that; Codex runs the call when a hook cannot start; hosted tools and MCP tools
are not inspected.
