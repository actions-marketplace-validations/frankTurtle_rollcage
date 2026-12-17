# Set up Rollcage in a repository (instructions for a coding agent or a person)

Rollcage adds safety checks to a GitHub repository so AI-written code is reviewed, scanned and
measured before it ships. This page is written so an agent can follow it step by step. A person can
follow it too.

Stable URL: https://raw.githubusercontent.com/frankTurtle/rollcage/main/SETUP.md

## What you get

By default the setup enables the pieces that run green in CI on a real example repository
([rollcage-example](https://github.com/frankTurtle/rollcage-example)):

| Piece | What it adds                                                               |
| ----- | -------------------------------------------------------------------------- |
| 01    | PR risk gate: one comment per pull request with a risk level (observe mode) |
| 02    | Agent policy: rules, a hook that blocks risky tool calls (Claude Code, Codex CLI, Qwen Code, Gemini CLI), a CI check |
| 03    | DORA metrics: a weekly delivery report                                      |
| 04    | Secrets guard: a gitleaks pre-commit hook and a CI scan                     |
| 05    | SBOM and CVE triage on every pull request                                   |
| 06    | Policy gates: workflow (and Terraform) rules                                |
| 10    | Provenance: a manual workflow to sign and verify a release artifact        |

Other pieces (07, 08, 09, 11, 13, 14) are not set up by this command; see
[docs/adopting.md](https://raw.githubusercontent.com/frankTurtle/rollcage/main/docs/adopting.md).

## Requirements

- Run it from the root of a git repository that has at least one commit, on a branch that is not
  `main`.
- The repository needs an `origin` remote on GitHub. For a repository with no remote yet, pass
  `--owner <login> --repo <name>` (the command stops with "cannot tell the GitHub owner" without
  them).
- `git` and Node 20 or newer. `pnpm` and Node 24 are needed only to build the piece 02 hook; without
  them the command skips the hook and prints how to build it.
- Network access to github.com and raw.githubusercontent.com.

## Steps

1. Create a branch: `git switch -c chore/rollcage`.
2. Preview. Nothing is written:

   ```bash
   npx rollcage-init --dry-run
   ```

   No npm? Use the fallback: `curl -fsSL https://raw.githubusercontent.com/frankTurtle/rollcage/main/init/rollcage-init.mjs | node - --dry-run`.

3. Run it for real:

   ```bash
   npx rollcage-init
   ```

   Fallback without npm: `curl -fsSL https://raw.githubusercontent.com/frankTurtle/rollcage/main/init/rollcage-init.mjs | node -`.

   Options (add after the command, or after `node -` for the curl fallback):
   - `--pieces 01,04,05` enables only those pieces. `--without 03,10` removes some from the default.
   - `npm create rollcage -- <options>` is the same command (once `create-rollcage` is published).
   - `--factory` also adds piece 15, the software factory, and the pieces it needs (01, 02, 04, 05, 06). It is
     never on by default, and it does nothing until the `FACTORY_ENABLED` repository variable is `true`.
   - `--ci azure-devops` writes `azure-pipelines.yml` (pieces 01, 02, 04, 05, 06) instead of GitHub
     workflows, for repositories built on Azure DevOps. See `docs/azure-devops.md`.
   - `--ref v0.14.0` picks the Rollcage release. It is resolved to a commit SHA and every reference
     is pinned to that SHA.
   - `--owner <login>` and `--repo <name>` if there is no `origin` remote on GitHub (also add them
     to the preview in step 2).
   - `--no-build` skips building the piece 02 hook.
   - `--agent claude,codex,qwen,gemini` picks the coding agents the piece 02 hook guards (default
     `claude`). Ask the user which agents the team uses. Each one gets its hook settings file
     (`.claude/settings.json`, `.codex/hooks.json`, `.qwen/settings.json`, `.gemini/settings.json`).
     Without `claude`, the hook, its config and its audit log go in `.rollcage/` instead of `.claude/`.

   It never overwrites an existing file; it lists those as `skipped`. It reads the repo to avoid
   duplicating jobs your own workflows already call.

4. Read the output. Each line says `written`, `skipped` or `manual`. Then do the printed "Next
   steps". The common ones:
   - Set `compare-at` in `.github/workflows/dora-weekly.yml` to the day the team started using AI
     tools (ask the user if you do not know it). It is prefilled with today's date and marked
     `# SET THIS`.
   - Review `policy/AI_CODING_AGENT_POLICY.md` and `allowed_hosts` in `agent-policy.yml` (in
     `.claude/` or `.rollcage/`, as the output says). Keep every `protected_paths` entry.
   - Codex, Qwen Code and Gemini CLI only run project hooks after a person trusts or approves them
     on their own machine (Codex: `/hooks`; Qwen Code: approve once interactively or trust the
     folder; Gemini CLI: trust the folder). Tell the user; an agent cannot do this for them.
   - Edit the build step in `.github/workflows/provenance.yml` for the project. It runs only by hand
     and writes a public Sigstore entry, so do not run it without the user's approval.
   - Organizations add a `GITLEAKS_LICENSE` repository secret. Personal accounts need nothing.
   - The commit hook for secrets needs `pre-commit` (`pip install pre-commit`) and `gitleaks`
     (`brew install gitleaks`). They are optional; the CI scan runs without them.

5. Commit the files on the branch with a conventional commit (for example
   `chore: add rollcage guardrails`) and open a pull request. Do not push to the default branch.
6. After the first pull request has run, a person makes the checks required with
   `docs/branch-protection.md` (written into the repo by the setup). Until then a red check is only advice.

## Rules for an agent doing this

- Do not edit `.claude/settings.json`, `.claude/agent-policy.yml`, `.claude/hooks/**`, `.rollcage/`,
  `.rollcage.json`, `.codex/`, `.qwen/`, `.gemini/`, the policy file or `CODEOWNERS` after setup.
  They are protected paths; a human edits them.
- Do not remove a SHA pin or replace it with a tag. To upgrade, rerun with a newer `--ref`.
- Do not run the provenance workflow, add repository secrets, or change branch protection yourself.
- If a step fails, report the exact output instead of working around it.

## Check it worked

- `git status` shows the new files and nothing else changed.
- Open the pull request: a "PR risk" comment appears, and the `rollcage` checks run.
- With the hook built, an agent's edit to `agent-policy.yml` is blocked with rule
  `protected-path`. To test it by hand, run `node .claude/hooks/agent-policy-hook.mjs selftest`
  (or `node .rollcage/hooks/agent-policy-hook.mjs selftest --agent codex`, and so on per agent),
  which runs each agent's configured hook against a harmless call and a `.env` read, and runs the
  SessionStart hook.
- Start a session in the repository: its first line says `Rollcage guard loaded`. No such line
  means the hooks did not load (wrong folder, untrusted folder, or hooks switched off).

Status: the checks have run in CI on the example repository. The other pieces are being proven
against live services; see [docs/follow-ups.md](https://raw.githubusercontent.com/frankTurtle/rollcage/main/docs/follow-ups.md).
