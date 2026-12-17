# rollcage-init

One command that adds [Rollcage](https://github.com/frankTurtle/rollcage) guardrails to a
repository where AI coding agents write code.

```bash
npx rollcage-init --dry-run   # show what it would add
npx rollcage-init             # add it
```

Run it in the root of a git repository. It adds:

- GitHub Actions workflows for the PR risk gate, agent policy check, DORA metrics, secrets scan,
  SBOM and CVE triage, policy gates and build provenance, each pinned to a full commit SHA.
- A coding agent hook and settings (Claude Code by default; `--agent` adds Codex, Qwen Code or
  Gemini CLI) that block secret reads, force-pushes, `--no-verify` commits and pushes, writes outside the repo and calls to unlisted
  hosts, log every tool call to a hash-chained audit log, and open each session with
  "Rollcage guard loaded" so you can see the guard is on.
- A one-page AI coding agent policy, CODEOWNERS and a risk gate config.

It never overwrites an existing file. Review the diff, commit it on a branch and open a pull
request; the output lists the next steps.

## Options

| Option | Meaning |
| --- | --- |
| `--dry-run` | Print what would be written, change nothing. |
| `--pieces <list>` / `--without <list>` | Choose pieces (default `01,02,03,04,05,06,10`). |
| `--factory` | Also add piece 15, the software factory, and the pieces it needs. |
| `--ci azure-devops` | Write `azure-pipelines.yml` for Azure DevOps instead of GitHub workflows ([docs](https://github.com/frankTurtle/rollcage/blob/main/docs/azure-devops.md)). |
| `--ref <ref>` | Rollcage tag, branch or commit to pin to (default: this package's version). |
| `--dir <path>` | Target repository (default: current directory). |
| `--json` | Machine-readable output. |

`npx rollcage-init --help` lists every option. `npm create rollcage` runs the same installer.

## Links

- [Rollcage README](https://github.com/frankTurtle/rollcage#readme)
- [Threat model](https://github.com/frankTurtle/rollcage/blob/main/docs/threat-model.md): what each
  control does and does not guarantee
- [Worked example](https://github.com/frankTurtle/rollcage-example)

MIT licensed.
