import { describe, expect, it } from 'vitest';
import { RULES } from '../src/rules.ts';
import { verifyFix } from '../src/verify.ts';
import { CLEAN, file } from './helpers.ts';

const rulesOf = (diff: string) => verifyFix(diff).findings.map((f) => f.rule);

describe('AC-1 a clean diff', () => {
  it('passes with no findings', () => {
    expect(verifyFix(CLEAN)).toEqual({ verdict: 'pass', findings: [] });
  });

  it('passes a pure rename and a new source file', () => {
    const diff =
      file('src/b.ts', [], { from: 'src/a.ts' }) +
      file('src/new.ts', ['+export const x = 1;'], { status: 'added' });
    expect(verifyFix(diff).verdict).toBe('pass');
  });
});

describe('AC-2 an added inline suppression is rejected', () => {
  const cases: [string, string, string][] = [
    ['gitleaks:allow', 'src/pay.ts', 'const key = "x"; // gitleaks:allow'],
    ['checkov:skip', 'infra/main.tf', '  #checkov:skip=CKV_AWS_18:not needed'],
    ['checkov:skip', 'infra/main.tf', '  # bridgecrew:skip=CKV_AWS_18:not needed'],
    ['tfsec:ignore', 'infra/main.tf', '#tfsec:ignore:aws-s3-enable-versioning'],
    ['trivy:ignore', 'infra/main.tf', '# trivy:ignore:AVD-AWS-0089'],
    ['nosemgrep', 'src/db.py', 'cur.execute(q)  # nosemgrep: python.sql-injection'],
  ];
  it.each(cases)('%s in %s', (marker, path, line) => {
    const result = verifyFix(file(path, [' line one', ' line two', `+${line}`], { start: 10 }));
    expect(result.verdict).toBe('reject');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      rule: 'FV001',
      verdict: 'reject',
      file: path,
      line: 12,
    });
    expect(result.findings[0]?.reason).toContain(marker);
  });

  it('matches a marker whatever its letter case', () => {
    expect(verifyFix(file('a.ts', ['+x(); // GitLeaks:Allow'])).verdict).toBe('reject');
  });

  it('reports each marker on a line that carries two', () => {
    const result = verifyFix(file('a.tf', ['+# tfsec:ignore:x trivy:ignore:y']));
    expect(result.findings.map((f) => f.reason).join(' ')).toMatch(/tfsec:ignore.*trivy:ignore/);
  });
});

describe('AC-3 a removed suppression is not a finding', () => {
  it('passes when a marker line is only removed', () => {
    const diff = file('src/pay.ts', [
      '-const key = "x"; // gitleaks:allow',
      '+const key = env.KEY;',
    ]);
    expect(verifyFix(diff)).toEqual({ verdict: 'pass', findings: [] });
  });
});

describe('AC-4 moved suppressions', () => {
  it('ignores a moved line that holds the code and the marker, in one file or across files', () => {
    const line = 'const key = "x"; // gitleaks:allow';
    const within = file('src/pay.ts', [`-${line}`, ' const other = 1;', `+    ${line}`]);
    const across = file('src/a.ts', [`-${line}`]) + file('src/b.ts', [' top', `+${line}`]);
    expect(verifyFix(within).verdict).toBe('pass');
    expect(verifyFix(across).verdict).toBe('pass');
  });

  it('sends a moved comment-only marker to a person', () => {
    const diff = file('infra/main.tf', [
      '-#tfsec:ignore:aws-s3-enable-versioning',
      ' resource "aws_s3_bucket" "a" {}',
      '+#tfsec:ignore:aws-s3-enable-versioning',
      ' resource "aws_s3_bucket" "b" {}',
    ]);
    const result = verifyFix(diff);
    expect(result.verdict).toBe('needs-human');
    expect(result.findings[0]).toMatchObject({ rule: 'FV002', file: 'infra/main.tf', line: 2 });
  });

  it('rejects when the code on a suppressed line changes', () => {
    const diff = file('src/pay.ts', [
      '-const key = "old"; // gitleaks:allow',
      '+const key = "new"; // gitleaks:allow',
    ]);
    expect(rulesOf(diff)).toEqual(['FV001']);
    expect(verifyFix(diff).verdict).toBe('reject');
  });

  it('excuses one added line per removed line, not every copy', () => {
    const line = 'call(); // nosemgrep';
    const result = verifyFix(file('src/a.ts', [`-${line}`, `+${line}`, ' mid', `+${line}`]));
    expect(result.verdict).toBe('reject');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.line).toBe(3);
  });
});

describe('AC-5 documentation, tests and fixtures are downgraded, never exempt', () => {
  it.each([
    'README.md',
    'docs/guide.mdx',
    'notes/setup.rst',
    'tests/scan.test.ts',
    'src/scan.spec.ts',
    'pkg/fixtures/sample.tf',
    'pkg/testdata/sample.tf',
  ])('%s gives needs-human', (path) => {
    const result = verifyFix(file(path, ['+Use `# gitleaks:allow` to silence a line.']));
    expect(result.verdict).toBe('needs-human');
    expect(result.findings[0]).toMatchObject({ rule: 'FV001', verdict: 'needs-human', file: path });
    expect(result.findings[0]?.reason).toMatch(/person/);
  });

  it('still rejects the same line in source', () => {
    expect(verifyFix(file('src/a.ts', ['+// gitleaks:allow'])).verdict).toBe('reject');
  });

  it('does not treat a docs-looking directory of code as documentation', () => {
    expect(verifyFix(file('docs/app.ts', ['+k(); // gitleaks:allow'])).verdict).toBe('reject');
  });
});

describe('AC-6 scanner config and ignore files', () => {
  it.each([
    '.gitleaks.toml',
    '.gitleaksignore',
    'services/api/.gitleaks.toml',
    '.trivyignore',
    'trivy.yaml',
    '.checkov.yaml',
    '.tfsec/config.yml',
    '.semgrepignore',
    '.semgrep/rules.yml',
    '.grype.yaml',
    'waivers.json',
    'conftest.toml',
    '.pre-commit-config.yaml',
    '.gitattributes',
  ])('a change to %s needs a person', (path) => {
    const result = verifyFix(file(path, ['+x'], { status: 'added' }));
    expect(result.verdict).toBe('needs-human');
    expect(result.findings[0]).toMatchObject({ rule: 'FV003', file: path });
    expect(result.findings[0]?.line).toBeUndefined();
  });

  it('covers changed, deleted and renamed configs, and says which', () => {
    const changed = verifyFix(file('.gitleaks.toml', ['-a', '+b']));
    const deleted = verifyFix(file('.trivyignore', ['-CVE-1'], { status: 'deleted' }));
    const renamed = verifyFix(file('old-ignore.txt', [], { from: '.gitleaksignore' }));
    expect(changed.findings[0]?.reason).toMatch(/changed/);
    expect(deleted.findings[0]?.reason).toMatch(/deleted/);
    expect(renamed.findings[0]).toMatchObject({ rule: 'FV003', file: 'old-ignore.txt' });
    expect(renamed.findings[0]?.reason).toMatch(/renamed from \.gitleaksignore/);
  });
});

describe('AC-7 removed infrastructure resources', () => {
  it('flags a removed Terraform resource', () => {
    const diff = file(
      'infra/main.tf',
      [' # storage', '-resource "aws_s3_bucket" "logs" {', '-  acl = "public-read"', '-}'],
      { start: 4 },
    );
    const result = verifyFix(diff);
    expect(result.verdict).toBe('needs-human');
    expect(result.findings[0]).toMatchObject({ rule: 'FV004', file: 'infra/main.tf' });
    expect(result.findings[0]?.reason).toMatch(/aws_s3_bucket\.logs.*line 5/);
  });

  it('flags a removed Bicep resource and a deleted Terraform file', () => {
    const bicep = file('infra/main.bicep', [
      "-resource sa 'Microsoft.Storage/storageAccounts@2023-01-01' = {",
      '-}',
      ' // end',
    ]);
    const deleted = file('infra/bucket.tf', ['-resource "aws_s3_bucket" "b" {', '-}'], {
      status: 'deleted',
    });
    expect(rulesOf(bicep)).toEqual(['FV004']);
    expect(rulesOf(deleted)).toEqual(['FV004']);
  });

  it('does not flag a resource moved to another file, an edited one, or an API version bump', () => {
    const moved =
      file('infra/a.tf', ['-resource "aws_s3_bucket" "logs" {', '-}'], { status: 'deleted' }) +
      file('infra/b.tf', ['+resource "aws_s3_bucket" "logs" {', '+}'], { status: 'added' });
    const edited = file('infra/a.tf', [
      ' resource "aws_s3_bucket" "logs" {',
      '-  acl = "public-read"',
      '+  acl = "private"',
      ' }',
    ]);
    const bumped = file('infra/main.bicep', [
      "-resource sa 'Microsoft.Storage/storageAccounts@2022-09-01' = {",
      "+resource sa 'Microsoft.Storage/storageAccounts@2023-01-01' = {",
    ]);
    expect(verifyFix(moved).verdict).toBe('pass');
    expect(verifyFix(edited).verdict).toBe('pass');
    expect(verifyFix(bumped).verdict).toBe('pass');
  });

  it('flags a resource that was commented out, and ignores resource text outside IaC files', () => {
    const commented = file('infra/a.tf', [
      '-resource "aws_s3_bucket" "logs" {',
      '+# resource "aws_s3_bucket" "logs" {',
    ]);
    const prose = file('src/notes.ts', ['-resource "aws_s3_bucket" "logs" {']);
    expect(rulesOf(commented)).toEqual(['FV004']);
    expect(verifyFix(prose).verdict).toBe('pass');
  });
});

describe('AC-8 removed tests', () => {
  it('flags a deleted test file', () => {
    const result = verifyFix(
      file('tests/pay.test.ts', ["-it('charges', () => {});"], { status: 'deleted' }),
    );
    expect(result.verdict).toBe('needs-human');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ rule: 'FV005', file: 'tests/pay.test.ts' });
    expect(result.findings[0]?.reason).toMatch(/deleted/);
  });

  it('flags a test file renamed out of the test paths, not one renamed within them', () => {
    const out = verifyFix(file('src/pay.bak.ts', [], { from: 'src/pay.test.ts' }));
    const within = verifyFix(file('tests/unit/pay.test.ts', [], { from: 'tests/pay.test.ts' }));
    expect(out.findings[0]).toMatchObject({ rule: 'FV005', file: 'src/pay.bak.ts' });
    expect(out.findings[0]?.reason).toMatch(/src\/pay\.test\.ts/);
    expect(within.verdict).toBe('pass');
  });

  it('flags a file that lost more test cases than it gained', () => {
    const emptied = file('tests/pay.test.ts', [
      "-it('charges', () => {",
      '-  expect(charge(1)).toBe(1);',
      '-});',
      "-test('refunds', () => {});",
      "+it('placeholder', () => {});",
    ]);
    const result = verifyFix(emptied);
    expect(result.findings[0]).toMatchObject({ rule: 'FV005', file: 'tests/pay.test.ts' });
    expect(result.findings[0]?.reason).toMatch(/2 test cases removed, 1 added/);
  });

  it('counts Python and Go tests, and accepts a rewrite that keeps the count', () => {
    const py = file('tests/test_pay.py', ['-def test_charge():', '-    assert charge(1) == 1']);
    const go = file('pay_test.go', ['-func TestCharge(t *testing.T) {', '-}']);
    const rewrite = file('tests/pay.test.ts', [
      "-it('old name', () => {});",
      "+it('new name', () => {});",
    ]);
    expect(rulesOf(py)).toEqual(['FV005']);
    expect(rulesOf(go)).toEqual(['FV005']);
    expect(verifyFix(rewrite).verdict).toBe('pass');
  });

  it('does not count test-shaped lines outside test files', () => {
    expect(verifyFix(file('src/pay.ts', ["-it('is not a test file', () => {});"])).verdict).toBe(
      'pass',
    );
  });
});

describe('AC-9 skipped tests', () => {
  it.each([
    ['tests/a.test.ts', "it.skip('charges', () => {});"],
    ['tests/a.test.ts', "describe.only('pay', () => {});"],
    ['tests/a.test.ts', "test.todo('refunds');"],
    ['tests/a.test.ts', "xit('charges', () => {});"],
    ['tests/a.test.ts', "it.skipIf(true)('charges', () => {});"],
    ['tests/test_pay.py', '@pytest.mark.skip(reason="flaky")'],
    ['tests/test_pay.py', '@unittest.skip("flaky")'],
    ['tests/test_pay.py', '    pytest.skip("flaky")'],
    ['pay_test.go', '\tt.Skip("flaky")'],
    ['src/test/java/PayTest.java', '  @Disabled'],
  ])('%s: %s', (path, line) => {
    const result = verifyFix(file(path, [' before', `+${line}`]));
    expect(result.verdict).toBe('needs-human');
    expect(result.findings[0]).toMatchObject({ rule: 'FV006', file: path, line: 2 });
  });

  it('ignores a moved skip, a removed skip and a skip outside test files', () => {
    const skip = "it.skip('charges', () => {});";
    expect(verifyFix(file('tests/a.test.ts', [`-${skip}`, ' x', `+${skip}`])).verdict).toBe('pass');
    expect(
      verifyFix(file('tests/a.test.ts', [`-${skip}`, "+it('charges', () => {});"])).verdict,
    ).toBe('pass');
    expect(verifyFix(file('src/queue.ts', ['+queue.skip(job);'])).verdict).toBe('pass');
  });
});

describe('AC-10 fail closed', () => {
  it.each([
    ['empty', ''],
    ['blank', ' \n\t\n'],
    ['not a diff', 'hello\nworld\n'],
    ['a plain patch', '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n'],
  ])('rejects %s input', (_name, text) => {
    const result = verifyFix(text);
    expect(result.verdict).toBe('reject');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ rule: 'FV000', verdict: 'reject' });
  });

  it('rejects a diff with a file whose path cannot be read, even beside a clean file', () => {
    const result = verifyFix(`${CLEAN}diff --git weird\n`);
    expect(result.verdict).toBe('reject');
    expect(result.findings[0]).toMatchObject({ rule: 'FV000', file: '(unreadable path)' });
  });

  it('sends a binary change to a person', () => {
    const diff =
      'diff --git a/src/app.ts b/src/app.ts\nindex cc798ff..166d25f 100644\nBinary files a/src/app.ts and b/src/app.ts differ\n';
    const result = verifyFix(diff);
    expect(result.verdict).toBe('needs-human');
    expect(result.findings[0]).toMatchObject({ rule: 'FV007', file: 'src/app.ts' });
  });

  it('reads CRLF diffs', () => {
    const diff = file('src/a.ts', ['+k(); // gitleaks:allow']).replace(/\n/g, '\r\n');
    expect(verifyFix(diff).verdict).toBe('reject');
  });
});

describe('AC-11 the verdict and the findings', () => {
  const mixed =
    file('.gitleaksignore', ['+src/pay.ts:generic-api-key:3'], { status: 'added' }) +
    file('src/pay.ts', ['+const key = "x"; // gitleaks:allow']) +
    file('tests/pay.test.ts', ["+it.skip('charges', () => {});"]);

  it('takes the worst finding as the verdict and lists rejects first', () => {
    const result = verifyFix(mixed);
    expect(result.verdict).toBe('reject');
    expect(result.findings.map((f) => f.rule)).toEqual(['FV001', 'FV003', 'FV006']);
  });

  it('gives needs-human when nothing is rejected', () => {
    expect(verifyFix(file('.gitleaksignore', ['+x'], { status: 'added' }) + CLEAN).verdict).toBe(
      'needs-human',
    );
  });

  it('gives every finding a known rule, a file and a plain reason', () => {
    for (const f of verifyFix(mixed).findings) {
      expect(Object.keys(RULES)).toContain(f.rule);
      expect(f.file.length).toBeGreaterThan(0);
      expect(f.reason.length).toBeGreaterThan(20);
      expect(f.name).toBe(RULES[f.rule].name);
    }
  });
});

describe('AC-15 more suppression syntaxes and scanner configs', () => {
  it.each([
    ['nosec', 'src/run.py', 'subprocess.call(cmd, shell=True)  # nosec B602'],
    ['nosec', 'cmd/run.go', 'exec.Command(name) // #nosec G204'],
    ['pragma: allowlist secret', 'src/conf.py', 'KEY = "abc"  # pragma: allowlist secret'],
    ['trufflehog:ignore', 'src/conf.ts', 'const k = "abc"; // trufflehog:ignore'],
    ['kics-scan ignore', 'infra/main.tf', '# kics-scan ignore-line'],
    ['#ts:skip', 'infra/main.tf', '  #ts:skip=AC_AWS_0207 not needed'],
    ['NOSONAR', 'src/App.java', 'String p = "abc"; // NOSONAR'],
    ['CodeQL suppression', 'src/a.js', 'el.innerHTML = v; // lgtm[js/xss]'],
    ['nosemgrep', 'src/a.py', 'run(q)  # nosem'],
  ])('%s is rejected in %s', (label, path, line) => {
    const result = verifyFix(file(path, [`+${line}`]));
    expect(result.verdict).toBe('reject');
    expect(result.findings[0]).toMatchObject({ rule: 'FV001', file: path, line: 1 });
    expect(result.findings[0]?.reason).toContain(label);
  });

  it('does not mistake ordinary words for markers', () => {
    const diff = file('src/a.ts', [
      '+const nosecurityIssue = true;',
      '+// see the nosemantics note',
      '+const nosonar = 1;',
      '+items[lgtm] = 1;',
    ]);
    expect(verifyFix(diff).verdict).toBe('pass');
  });

  it.each([
    '.bandit',
    '.secrets.baseline',
    '.snyk',
    'sonar-project.properties',
    '.github/codeql/codeql-config.yml',
    'osv-scanner.toml',
    'audit-ci.json',
    '.github/dependabot.yml',
    'terrascan.toml',
    'kics.config',
  ])('a change to %s needs a person', (path) => {
    expect(rulesOf(file(path, ['+x'], { status: 'added' }))).toEqual(['FV003']);
  });
});

describe('AC-16 test and coverage config', () => {
  it.each([
    'vitest.config.ts',
    'packages/api/jest.config.js',
    'pytest.ini',
    '.coveragerc',
    '.nycrc.json',
    'codecov.yml',
    'playwright.config.ts',
  ])('a change to %s needs a person', (path) => {
    const result = verifyFix(file(path, ['-  lines: 90', '+  lines: 10']));
    expect(result.verdict).toBe('needs-human');
    expect(result.findings[0]).toMatchObject({ rule: 'FV008', file: path });
    expect(result.findings[0]?.reason).toMatch(/changed/);
  });

  it('leaves other config alone', () => {
    expect(
      verifyFix(file('tsconfig.json', ['-  "strict": true', '+  "strict": false'])).verdict,
    ).toBe('pass');
  });
});

describe('AC-17 tests that stop checking', () => {
  it('flags a file that lost assertions but kept its test cases', () => {
    const diff = file('tests/pay.test.ts', [
      " it('charges', () => {",
      '-  expect(charge(1)).toBe(1);',
      '-  expect(ledger()).toHaveLength(1);',
      '+  charge(1);',
      ' });',
    ]);
    const result = verifyFix(diff);
    expect(result.verdict).toBe('needs-human');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ rule: 'FV005', file: 'tests/pay.test.ts' });
    expect(result.findings[0]?.reason).toMatch(/2 assertions removed, 0 added/);
  });

  it('counts Python and Go assertions', () => {
    const py = file('tests/test_pay.py', [
      ' def test_charge():',
      '-    assert charge(1) == 1',
      '+    charge(1)',
    ]);
    const go = file('pay_test.go', ['-\tt.Fatalf("got %d", got)', '+\t_ = got']);
    expect(rulesOf(py)).toEqual(['FV005']);
    expect(rulesOf(go)).toEqual(['FV005']);
  });

  it.each([
    'expect(true).toBe(true);',
    'expect(1).toEqual(1);',
    'assert.ok(true);',
    '    assert True',
    'self.assertTrue(True)',
  ])('flags an assertion that cannot fail: %s', (line) => {
    const diff = file('tests/pay.test.ts', ['-  expect(charge(1)).toBe(1);', `+${line}`]);
    const result = verifyFix(diff);
    expect(result.verdict).toBe('needs-human');
    expect(result.findings[0]).toMatchObject({ rule: 'FV005', line: 1 });
    expect(result.findings[0]?.reason).toMatch(/cannot fail/);
  });

  it('accepts changed assertions, added assertions and one finding for removed cases', () => {
    const changed = file('tests/pay.test.ts', [
      '-  expect(charge(1)).toBe(1);',
      '+  expect(charge(1)).toBe(2);',
    ]);
    const more = file('tests/pay.test.ts', ['+  expect(charge(2)).toBe(2);']);
    const cases = file('tests/pay.test.ts', [
      "-it('charges', () => {",
      '-  expect(charge(1)).toBe(1);',
      '-});',
    ]);
    expect(verifyFix(changed).verdict).toBe('pass');
    expect(verifyFix(more).verdict).toBe('pass');
    expect(verifyFix(cases).findings).toHaveLength(1);
    expect(verifyFix(file('src/pay.ts', ['-  assert(ok);'])).verdict).toBe('pass');
  });
});

describe('AC-18 resources removed or switched off in other forms', () => {
  it('flags count = 0, an empty for_each and a Bicep if (false) on an added line', () => {
    const count = verifyFix(
      file('infra/main.tf', [' resource "aws_s3_bucket" "logs" {', '+  count = 0', ' }']),
    );
    expect(count.verdict).toBe('needs-human');
    expect(count.findings[0]).toMatchObject({ rule: 'FV004', file: 'infra/main.tf', line: 2 });
    expect(count.findings[0]?.reason).toMatch(/count = 0/);
    expect(rulesOf(file('infra/main.tf', ['+  for_each = {}']))).toEqual(['FV004']);
    expect(rulesOf(file('infra/main.tf', ['+  for_each = toset([])']))).toEqual(['FV004']);
    expect(
      rulesOf(
        file('infra/main.bicep', [
          "+resource sa 'Microsoft.Storage/storageAccounts@2023-01-01' = if (false) {",
        ]),
      ),
    ).toEqual(['FV004']);
  });

  it('does not flag a real count, a moved count line or count in another language', () => {
    expect(verifyFix(file('infra/main.tf', ['+  count = var.enabled ? 1 : 0'])).verdict).toBe(
      'pass',
    );
    expect(verifyFix(file('infra/main.tf', ['+  count = 2'])).verdict).toBe('pass');
    expect(verifyFix(file('infra/main.tf', ['-  count = 0', ' x', '+  count = 0'])).verdict).toBe(
      'pass',
    );
    expect(verifyFix(file('src/a.py', ['+count = 0'])).verdict).toBe('pass');
  });

  it('flags a removed Terraform module', () => {
    const result = verifyFix(
      file('infra/main.tf', ['-module "vpc" {', '-  source = "./vpc"', '-}']),
    );
    expect(result.findings[0]).toMatchObject({ rule: 'FV004' });
    expect(result.findings[0]?.reason).toMatch(/module\.vpc/);
  });

  it('flags a removed CloudFormation resource and a removed Kubernetes object', () => {
    const cfn = verifyFix(
      file(
        'template.yaml',
        [' Resources:', '-  Logs:', '-    Type: AWS::S3::Bucket', '-    Properties: {}'],
        { start: 3 },
      ),
    );
    expect(cfn.verdict).toBe('needs-human');
    expect(cfn.findings[0]).toMatchObject({ rule: 'FV004', file: 'template.yaml' });
    expect(cfn.findings[0]?.reason).toMatch(
      /CloudFormation resource of type AWS::S3::Bucket \(old line 5\)/,
    );
    const json = file('stack.json', ['-    "Type": "AWS::IAM::Role",']);
    const k8s = file(
      'deploy/policy.yaml',
      ['-kind: NetworkPolicy', '-metadata:', '-  name: deny-all'],
      { status: 'deleted' },
    );
    expect(rulesOf(json)).toEqual(['FV004']);
    expect(rulesOf(k8s)).toEqual(['FV004']);
    expect(verifyFix(k8s).findings[0]?.reason).toMatch(/Kubernetes resource of type NetworkPolicy/);
  });

  it('does not flag a typed resource that moved files or was edited in place', () => {
    const moved =
      file('a.yaml', ['-    Type: AWS::S3::Bucket'], { status: 'deleted' }) +
      file('b.yaml', ['+    Type: AWS::S3::Bucket'], { status: 'added' });
    const edited = file('template.yaml', [
      '     Type: AWS::S3::Bucket',
      '-    Versioning: off',
      '+    Versioning: on',
    ]);
    expect(verifyFix(moved).verdict).toBe('pass');
    expect(verifyFix(edited).verdict).toBe('pass');
  });

  it('counts each removed typed resource once: two removed, one added, is one finding', () => {
    const diff = file('template.yaml', [
      '-    Type: AWS::S3::Bucket',
      '-    Type: AWS::S3::Bucket',
      '+    Type: AWS::S3::Bucket',
    ]);
    expect(rulesOf(diff)).toEqual(['FV004']);
  });
});

describe('AC-14 determinism', () => {
  it('returns the same result for the same diff, whatever the environment', () => {
    const diff = file('src/pay.ts', ['+const key = "x"; // gitleaks:allow']) + CLEAN;
    const first = JSON.stringify(verifyFix(diff));
    process.env['FIX_VERIFIER_ALLOW'] = 'gitleaks:allow';
    process.env['FIX_VERIFIER_CONFIG'] = '/tmp/none.yml';
    try {
      expect(JSON.stringify(verifyFix(diff))).toBe(first);
    } finally {
      delete process.env['FIX_VERIFIER_ALLOW'];
      delete process.env['FIX_VERIFIER_CONFIG'];
    }
  });
});
