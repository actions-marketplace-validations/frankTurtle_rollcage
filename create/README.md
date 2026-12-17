# create-rollcage

`npm create rollcage` sets up [Rollcage](https://github.com/frankTurtle/rollcage) guardrails in a
repository where AI coding agents write code. It is an alias for
[`rollcage-init`](https://www.npmjs.com/package/rollcage-init) of the same version and takes the
same options.

```bash
npm create rollcage -- --dry-run   # show what it would add
npm create rollcage                # add it
npm create rollcage -- --factory   # also add the software factory (piece 15)
```

Run it in the root of a git repository. It adds pinned GitHub Actions workflows (PR risk gate,
agent policy, secrets scan, SBOM triage, policy gates, provenance), a coding agent hook that blocks
risky tool calls, logs every call and says "Rollcage guard loaded" when a session starts, and a one-page agent policy. It never overwrites an existing
file.

See the [rollcage-init README](https://www.npmjs.com/package/rollcage-init) for every option, and
the [Rollcage README](https://github.com/frankTurtle/rollcage#readme) for what each piece does.

MIT licensed.
