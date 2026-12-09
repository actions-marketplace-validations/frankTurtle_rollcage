# 0017. The agent audit trail is exported, verified in CI and signed

Status: accepted.

The piece 02 hook writes its hash-chained log as the developer's user, the same user the agent
runs as. A reviewer pointed out that a same-user local log alone does not establish that every
action was observed: that user can rewrite the whole chain, cut the tail, or run without hooks.

We export the log into the repository (`.agent-audit/<chain id>/<start index>.jsonl`, lines copied
byte for byte), verify it in CI on every pull request and push, refuse any change to segments that
are already on the base commit, and sign the verified heads on the default branch with GitHub
artifact attestations (Sigstore), the mechanism pieces 10 and 15 already use. `audit reconcile`
compares the log with Claude Code's own transcript, a second writer, to surface calls the hook
missed.

Alternatives considered:

- Ship the log to an object-locked bucket. Stronger at write time, but it needs cloud credentials
  on every developer machine, and the hook would block on the network. Still the right choice for
  an organization that wants write-time guarantees; the trail format does not prevent it.
- Sign records on the developer's machine. The key would live with the same user, so it proves
  nothing more than the hash chain.
- Commit trailers carrying the chain head. Binds commits to the log, but the agent's own commits
  go through the same user, and it adds a git hook adopters must install.

Limits, stated in the piece README: CI only sees what was exported, so skipping the hook or never
exporting is not detected by CI; records written before the first export can be forged. A hard
guarantee needs the agent to run where the developer does not control the hook or the log.
