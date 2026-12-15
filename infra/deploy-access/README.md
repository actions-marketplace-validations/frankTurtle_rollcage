# Scoped deploy access for the AWS demo stacks

Pieces 04 and 08 deploy to AWS. Administrator or root credentials can do far more than these
deploys need, so this stack sets up one identity that can deploy and run the `rollcage-*` stacks
and nothing else in the account.

## How it fits together

| Identity | What it can do |
| --- | --- |
| IAM user `rollcage-deploy` (path `/deploy/`) | Holds the only long-lived access key. It can assume `rollcage-deployer` and do nothing else. |
| Role `rollcage-deployer` | Creates, updates and deletes `rollcage-*` stacks, but only by passing `rollcage-cfn-exec` to CloudFormation. Uploads SAM artifacts under `rollcage-*` in the SAM bucket. Runs the demos: invokes `rollcage-*` functions, reads their logs and audit tables, reads and writes `rollcage-*` and `rollcage/*` secrets, creates keys for the secrets-guard canary user, reads Cost Explorer. It cannot change this stack. |
| Role `rollcage-cfn-exec` | What CloudFormation acts as. Lambda, SNS, DynamoDB, CloudWatch Logs and EventBridge Scheduler on `rollcage-*` names only. Roles named `rollcage-*`, and only when they carry the workload boundary. A policy-less user under the secrets-guard path, for the canary. |
| Managed policy `rollcage-workload-boundary` | The permissions boundary on every role a rollcage stack creates. A function role can never do more than this, whatever its template says. |

The deployer cannot escalate through a stack. Every stack change goes through the execution role,
and the deployer's own policy has no access to stack resources. The execution role can only create
or change a role's policies when that role carries the boundary, and it cannot remove a boundary.
The deploy identities live under `/deploy/`, outside the `role/rollcage-*` pattern, so the execution
role cannot edit them either.

Other stacks, secrets and schedules in the account are untouched. All `rollcage-*` stacks must be in
one region, the region you deploy this stack in.

## Set it up (once, with administrator credentials)

```bash
BUCKET=$(aws cloudformation describe-stack-resources --stack-name aws-sam-cli-managed-default \
  --query 'StackResources[0].PhysicalResourceId' --output text)
aws cloudformation deploy --stack-name rollcage-deploy-access \
  --template-file infra/deploy-access/template.yaml --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides SamArtifactBucket=$BUCKET \
  --tags project=rollcage piece=deploy-access managed-by=cloudformation
```

If `aws-sam-cli-managed-default` does not exist yet, run any `sam deploy --resolve-s3` once with
administrator credentials to create it.

Then create the deploy user's key and two CLI profiles. Keep the secret half out of your terminal
history and screen recordings:

```bash
aws iam create-access-key --user-name rollcage-deploy   # copy the two values into the next step
aws configure --profile rollcage-deploy-user            # paste the key id and secret, region us-east-1
aws configure set role_arn arn:aws:iam::<account-id>:role/deploy/rollcage-deployer --profile rollcage-deploy
aws configure set source_profile rollcage-deploy-user --profile rollcage-deploy
aws configure set region us-east-1 --profile rollcage-deploy
AWS_PROFILE=rollcage-deploy aws sts get-caller-identity  # assumed-role/rollcage-deployer/...
```

### Require MFA (optional)

Deploy with `RequireMfa=true`, add an MFA device to `rollcage-deploy` in the IAM console, and add
`mfa_serial = arn:aws:iam::<account-id>:mfa/<device-name>` to the `rollcage-deploy` profile. The CLI
then asks for a code when it assumes the role.

## Deploying with it

Use `AWS_PROFILE=rollcage-deploy` and add three things to every deploy command in the pieces'
`DEPLOY.md`:

- `--role-arn arn:aws:iam::<account-id>:role/deploy/rollcage-cfn-exec`
- `--s3-prefix <stack-name>` on `sam deploy` (the deployer may write only under `rollcage-*`)
- `PermissionsBoundaryArn=arn:aws:iam::<account-id>:policy/deploy/rollcage-workload-boundary` in
  `--parameter-overrides`

A stack updated without `--role-arn` is refused, and so is a function role without the boundary.
Secrets you pass to a stack, such as a model key or a GitHub token, must be named `rollcage-*` or
`rollcage/*`, or the function cannot read them.

## Moving stacks that were deployed with administrator credentials

Older versions of the templates let AWS name the secrets-guard webhook secret and the cost
explainer schedule, so those names did not start with `rollcage`. The templates now name them, and
the next deploy replaces both. The execution role cannot delete the old ones, so run that one
deploy with administrator credentials and without `--role-arn`. Use the scoped profile from then
on. The new webhook secret has a new value: update the GitHub webhook if you set one up.

## What was proven

On 2026-12-14, in us-east-1, the three demo stacks (`rollcage-secrets-guard`, its canary and
`rollcage-aws-cost-explainer`) were moved from root credentials to this setup and redeployed with
the `rollcage-deploy` profile only. All three function and schedule roles now carry the boundary.
The cost explainer ran live through the boundary: it read Cost Explorer and the model key, and
published to SNS. The guard function returned 401 for a bad signature. The IAM policy simulator
showed the deployer denied on another project's secret and stacks, on this stack, and on creating
roles or changing code directly. It also showed the execution role denied a role without the
boundary.

## Tear down

Delete the `rollcage-*` stacks first (see each piece's `DEPLOY.md`), then:

```bash
aws iam delete-access-key --user-name rollcage-deploy --access-key-id <id>
aws cloudformation delete-stack --stack-name rollcage-deploy-access
```

Stacks that still name `rollcage-cfn-exec` as their role cannot be deleted once it is gone. Delete
them first.
