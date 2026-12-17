# Use Rollcage on Azure DevOps

Rollcage runs on Azure Pipelines through YAML templates in [`azure/`](../azure). They call the same
Node programs as the GitHub Actions, so a gate gives the same answer on both platforms. The Claude
Code hooks and the agent policy don't depend on a CI system, so they work unchanged.

Proof: [`azure-pipelines.yml`](../azure-pipelines.yml) runs every template below on each push to
`main` and `develop`, against [rollcage-example](https://github.com/frankTurtle/rollcage-example),
and checks that the gates block a tampered artifact, disabled hooks and a leaked token. The runs happen
in the `frankturtle/rollcage` Azure DevOps project. Microsoft no longer allows new public projects,
so the results are published back to GitHub: each commit and pull request shows the Azure Pipelines
check, and the Azure Pipelines badge on the README shows the latest `develop` result.

## What works where

| Piece | Azure Pipelines template | Notes |
| ----- | ------------------------ | ----- |
| 01 PR risk gate | `azure/steps/pr-risk-gate.yml` | Azure Repos pull requests. Posts one comment thread and updates it on later runs. |
| 02 Agent policy | `azure/steps/agent-policy.yml` | Same check and audit-trail verification. Sets `rollcageAudit.AGENT_AUDIT_PREDICATE`. |
| 04 Secrets guard | `azure/steps/secrets-guard.yml` | gitleaks CLI. No `GITLEAKS_LICENSE` needed (that is only for the GitHub Action). |
| 05 SBOM and CVE triage | `azure/steps/sbom-vuln-triage.yml` | Syft and Grype. Report on the run's Extensions tab, SBOM as a build artifact. |
| 06 Policy gates | `azure/steps/policy-gates.yml` | Terraform and Bicep rules apply as is (Bicep is compiled to ARM JSON first). The workflow rules read GitHub workflow YAML only. |
| 10 Provenance signing | `azure/steps/provenance.yml` | cosign with your own key pair, plus a signed SLSA provenance statement. See below. |
| All of the above | `azure/jobs/gates.yml` | One job per gate. |

Still GitHub only, because they read data that Azure DevOps keeps in a different shape:

- 03 DORA metrics and 07 CI failure triage read GitHub deployments, pull requests and Actions runs.
- 12 Golden path checks for a GitHub repository layout (`.github/` files, action pins).
- 15 Software factory is driven by GitHub issues and the Claude Code GitHub Action.
- CodeQL and OpenSSF Scorecard guard this repository on GitHub; they are not Rollcage pieces.

Pieces 08, 09, 11, 13 and 14 are CLIs and services that don't depend on a CI system; run them from
a `bash` step if you want them in a pipeline.

## Set it up

You need a GitHub service connection so Azure Pipelines can read the templates from this public
repository (Project settings > Service connections > New > GitHub). The examples call it `github`;
use your connection's name (one created by the Azure Pipelines GitHub App is named like
`github.com_<user>`).

Add `azure-pipelines.yml` to your repository:

```yaml
trigger:
  branches:
    include: [main]

resources:
  repositories:
    - repository: rollcage
      type: github
      name: frankTurtle/rollcage
      endpoint: github
      ref: refs/tags/v0.15.0

jobs:
  - template: azure/jobs/gates.yml@rollcage
    parameters:
      rollcageRef: v0.15.0 # keep equal to the ref above
```

Pin `ref` to a release tag and keep `rollcageRef` the same: the templates fetch that ref of
Rollcage to run the pieces.

Or pick single steps inside your own job:

```yaml
steps:
  - checkout: self
    fetchDepth: 0
  - template: azure/steps/agent-policy.yml@rollcage
  - template: azure/steps/secrets-guard.yml@rollcage
  - template: azure/steps/sbom-vuln-triage.yml@rollcage
    parameters:
      failOn: high
```

Each template's parameters are listed at its top. `workspace` (default
`$(Build.SourcesDirectory)`) is the directory the paths are relative to.

### PR risk gate on Azure Repos

Azure Repos ignores the `pr:` trigger. Make the pipeline a required check instead: Repos >
Branches > `main` > Branch policies > Build validation > add the pipeline. Then:

1. Give the build service permission to comment: Project settings > Repositories > your repository
   > Security > `<project> Build Service (<org>)` > **Contribute to pull requests**: Allow.
2. Optional: add a secret variable `ANTHROPIC_API_KEY` for the advisory model review. Without it the
   gate uses its deterministic rules only. For another model, set the `ROLLCAGE_LLM_*` variables
   from [models.md](models.md) instead.

The gate reads the diff from the pull request merge commit Azure Pipelines checks out, so the job
needs `fetchDepth: 0` (`azure/jobs/gates.yml` sets it). Reviewers who vote "Approved" or "Approved
with suggestions" count as approvals; group reviewers do not.

### Signing (piece 10)

GitHub artifact attestations are a GitHub service, and the public Sigstore certificate authority
does not accept Azure DevOps identity tokens. So on Azure Pipelines Rollcage signs with a cosign
key pair you own:

1. `cosign generate-key-pair`, then keep `cosign.pub` in your repository.
2. Add secret variables `COSIGN_PRIVATE_KEY` (the content of `cosign.key`; base64 encode it, since a
   secret variable holds one line) and `COSIGN_PASSWORD`, ideally in a variable group with
   approvals.
3. Sign in the build, verify before the deploy:

```yaml
- template: azure/steps/provenance.yml@rollcage
  parameters:
    mode: sign
    artifacts: dist/app.tgz
# ... later, in the deploy stage:
- template: azure/steps/provenance.yml@rollcage
  parameters:
    mode: verify
    artifacts: dist/app.tgz dist/app.tgz.provenance.json
    publicKey: cosign.pub
```

`sign` writes `<file>.sigstore.json` for each file and, by default, a signed
`<file>.provenance.json`: an in-toto statement with the build, pipeline, repository, commit and the
SHA-256 of each file. Signatures go to the public Rekor log unless you set `tlog: false` (then set
it on `verify` too).

### Bicep

Piece 06 compiles each `.bicep` file it finds with `bicep build` (or `az bicep build`) and runs the
`azure` Rego rules on the ARM JSON: storage accounts must require HTTPS, TLS 1.2 and no public blob
access (PG007), key vaults need purge protection, soft delete and restricted network access (PG008),
and role assignments and custom roles may not grant Owner-level access or wildcard actions (PG009). Files used only as local modules
are checked through the file that includes them. A file that fails to compile blocks the gate.
[rollcage-example](https://github.com/frankTurtle/rollcage-example/tree/develop/infra/azure) has a
working template.

### Agents

Self-hosted agents work, Linux or macOS, x86_64 or arm64. The templates install pinned scanner
versions and check each download against a SHA-256 digest committed in
[`azure/scripts/install-tool.sh`](../azure/scripts/install-tool.sh). They need `bash`, `git`,
`curl` and outbound HTTPS to github.com and registry.npmjs.org.
