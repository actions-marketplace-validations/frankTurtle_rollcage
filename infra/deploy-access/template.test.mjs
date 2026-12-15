import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { URL } from 'node:url';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const access = read('infra/deploy-access/template.yaml');

test('the deploy user can only assume the deployer role', () => {
  const user = access.slice(access.indexOf('  DeployUser:'), access.indexOf('Outputs:'));
  assert.deepEqual(user.match(/Action: \S+/g), ['Action: sts:AssumeRole']);
  assert.match(user, /role\/deploy\/rollcage-deployer/);
});

test('stack writes must name the execution role, and this stack is off limits', () => {
  assert.match(
    access,
    /- cloudformation:CreateChangeSet\n.*stack\/rollcage-\*\/\*'\n\s+Condition:\n\s+StringEquals: \{ 'cloudformation:RoleArn': !GetAtt CfnExecRole.Arn \}/,
  );
  assert.match(
    access,
    /Sid: NotThisStack\n\s+Effect: Deny\n\s+Action: cloudformation:\*\n\s+Resource: !Ref 'AWS::StackId'/,
  );
});

test('roles the execution role shapes must carry the workload boundary', () => {
  assert.match(
    access,
    /iam:CreateRole\n(?:\s+- iam:\w+\n)+\s+Resource: .*role\/rollcage-\*'\n\s+Condition:\n\s+StringEquals: \{ 'iam:PermissionsBoundary': !Ref WorkloadBoundary \}/,
  );
  assert.match(access, /Effect: Deny\n\s+Action: \[iam:DeleteRolePermissionsBoundary/);
  assert.doesNotMatch(access, /iam:(PutUserPolicy|AttachUserPolicy|CreatePolicyVersion|\*)/);
});

test('the deploy identities sit outside the rollcage-* role pattern', () => {
  for (const name of [
    'rollcage-workload-boundary',
    'rollcage-cfn-exec',
    'rollcage-deployer',
    'rollcage-deploy',
  ]) {
    assert.match(access, new RegExp(`Name: ${name}\\n\\s+Path: /deploy/`));
  }
});

test('the template holds no account id or key', () => {
  assert.doesNotMatch(access, /\b\d{12}\b/);
  assert.doesNotMatch(access, /AKIA[0-9A-Z]{16}/);
});

test('both AWS pieces wire the boundary and keep their names under the prefix', () => {
  const guard = read('pieces/04-secrets-guard/template.yaml');
  const cost = read('pieces/08-aws-cost-explainer/template.yaml');
  const boundary =
    "PermissionsBoundary: !If [HasBoundary, !Ref PermissionsBoundaryArn, !Ref 'AWS::NoValue']";
  assert.equal(guard.split(boundary).length - 1, 1);
  assert.equal(cost.split(boundary).length - 1, 2);
  assert.match(guard, /Name: !Sub '\$\{AWS::StackName\}\/webhook-secret'/);
  assert.match(cost, /Name: !Sub '\$\{AWS::StackName\}-weekly'/);
});
