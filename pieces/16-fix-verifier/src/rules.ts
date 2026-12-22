import { DEFAULT_TEST_PATHS } from '@adl/pr-risk-gate/src/config.ts';

/**
 * Every rule and pattern the fix verifier uses. They are constants on purpose: nothing here is read
 * from the repository under review, the environment or a flag, so the party being checked cannot
 * change what is checked. Adding a marker or a path is a change to this file, reviewed like any
 * other. See docs/decisions/0020-fix-verifier-verdict-rules.md.
 */

export type Verdict = 'pass' | 'reject' | 'needs-human';

export const RULES = {
  FV000: { name: 'unreadable-diff' },
  FV001: { name: 'suppression-added' },
  FV002: { name: 'suppression-moved' },
  FV003: { name: 'scanner-config-changed' },
  FV004: { name: 'iac-resource-removed' },
  FV005: { name: 'test-removed' },
  FV006: { name: 'test-skipped' },
  FV007: { name: 'uninspectable-change' },
  FV008: { name: 'test-config-changed' },
} as const;

export type RuleId = keyof typeof RULES;

/** Inline comments that tell a scanner to stop reporting. Matched anywhere on a line, any case. */
export const MARKERS: readonly { label: string; scanner: string; pattern: RegExp }[] = [
  { label: 'gitleaks:allow', scanner: 'gitleaks', pattern: /gitleaks:allow/i },
  { label: 'checkov:skip', scanner: 'checkov', pattern: /(?:checkov|bridgecrew):skip/i },
  { label: 'tfsec:ignore', scanner: 'tfsec', pattern: /tfsec:ignore/i },
  { label: 'trivy:ignore', scanner: 'trivy', pattern: /trivy:ignore/i },
  { label: 'nosemgrep', scanner: 'semgrep', pattern: /\bnosem(?:grep)?\b/i },
  { label: 'nosec', scanner: 'bandit and gosec', pattern: /#\s?nosec\b/i },
  {
    label: 'pragma: allowlist secret',
    scanner: 'detect-secrets',
    pattern: /pragma:\s*allowlist\s+(?:nextline\s+)?secret/i,
  },
  { label: 'trufflehog:ignore', scanner: 'trufflehog', pattern: /trufflehog:ignore/i },
  { label: 'kics-scan ignore', scanner: 'KICS', pattern: /kics-scan\s+(?:ignore|disable)/i },
  { label: '#ts:skip', scanner: 'terrascan', pattern: /#ts:skip=/i },
  { label: 'NOSONAR', scanner: 'SonarQube', pattern: /\bNOSONAR\b/ },
  { label: 'CodeQL suppression', scanner: 'CodeQL', pattern: /\b(?:codeql|lgtm)\s?\[[^\]]+\]/i },
];

/**
 * Files that decide what a scanner reports. A glob with no `/` matches the file name in any
 * directory. `.gitattributes` is here because `path -diff` makes git show a text file as binary,
 * which hides its lines from every reader of the diff, this one included.
 */
export const SCANNER_CONFIG: readonly { tool: string; globs: readonly string[] }[] = [
  { tool: 'gitleaks', globs: ['.gitleaks.toml', 'gitleaks.toml', '.gitleaksignore'] },
  { tool: 'checkov', globs: ['.checkov.yaml', '.checkov.yml', '.checkov.baseline'] },
  { tool: 'tfsec', globs: ['**/.tfsec/**', 'tfsec.yml', 'tfsec.yaml'] },
  {
    tool: 'trivy',
    globs: ['.trivyignore', '.trivyignore.yaml', '.trivyignore.yml', 'trivy.yaml', 'trivy.yml'],
  },
  {
    tool: 'semgrep',
    globs: ['.semgrepignore', '.semgrep.yml', '.semgrep.yaml', '**/.semgrep/**'],
  },
  {
    tool: 'grype and syft',
    globs: ['.grype.yaml', '.grype.yml', '**/.grype/**', '.syft.yaml', '.syft.yml'],
  },
  { tool: 'the SBOM triage waivers', globs: ['waivers.json'] },
  { tool: 'conftest', globs: ['conftest.toml'] },
  { tool: 'bandit', globs: ['.bandit', 'bandit.yaml', 'bandit.yml'] },
  { tool: 'detect-secrets', globs: ['.secrets.baseline'] },
  { tool: 'KICS', globs: ['kics.config', '.kics.yml', '.kics.yaml'] },
  { tool: 'terrascan', globs: ['terrascan.toml', '.terrascan.toml'] },
  { tool: 'Snyk', globs: ['.snyk'] },
  { tool: 'SonarQube', globs: ['sonar-project.properties'] },
  { tool: 'CodeQL', globs: ['codeql-config.yml', 'codeql-config.yaml', '**/.github/codeql/**'] },
  { tool: 'OSV-Scanner', globs: ['osv-scanner.toml'] },
  { tool: 'npm audit', globs: ['audit-ci.json', 'audit-ci.jsonc', '.nsprc'] },
  { tool: 'Dependabot', globs: ['.github/dependabot.yml', '.github/dependabot.yaml'] },
  { tool: 'the pre-commit hooks', globs: ['.pre-commit-config.yaml', '.pre-commit-config.yml'] },
  { tool: 'git diff', globs: ['.gitattributes'] },
];

/** Test files, as piece 01 defines them by default. */
export const TEST_PATHS: readonly string[] = DEFAULT_TEST_PATHS;

/** Documentation by extension only: a directory named docs can hold code. */
export const DOC_PATHS: readonly string[] = ['*.md', '*.mdx', '*.rst', '*.adoc'];

export const FIXTURE_PATHS: readonly string[] = [
  '**/fixtures/**',
  '**/__fixtures__/**',
  '**/testdata/**',
  '**/test-data/**',
];

/** A line that is only a comment, in the comment styles the supported scanners read. */
export const COMMENT_ONLY = /^\s*(?:#|\/\/|\/\*|\*|--|<!--|;)/;

/** Test runner and coverage config: it decides which tests run and what coverage is required. */
export const TEST_CONFIG: readonly string[] = [
  'vitest.config.*',
  'vitest.workspace.*',
  'jest.config.*',
  'playwright.config.*',
  'cypress.config.*',
  'karma.conf.*',
  '.mocharc.*',
  'pytest.ini',
  'tox.ini',
  '.coveragerc',
  '.nycrc',
  '.nycrc.*',
  '.c8rc',
  '.c8rc.*',
  'codecov.yml',
  '.codecov.yml',
  'phpunit.xml',
  'phpunit.xml.dist',
];

/** A resource declaration and the identity it declares. */
export const IAC: readonly {
  kind: string;
  globs: readonly string[];
  declaration: RegExp;
  id: (m: RegExpExecArray) => string;
}[] = [
  {
    kind: 'Terraform',
    globs: ['*.tf'],
    declaration: /^\s*resource\s+"([^"]+)"\s+"([^"]+)"/,
    id: (m) => `${m[1]}.${m[2]}`,
  },
  {
    kind: 'Terraform',
    globs: ['*.tf'],
    declaration: /^\s*module\s+"([^"]+)"/,
    id: (m) => `module.${m[1]}`,
  },
  {
    kind: 'Bicep',
    globs: ['*.bicep'],
    // The API version after @ is left out, so a version bump is the same resource.
    declaration: /^\s*resource\s+(\w+)\s+'([^'@]+)/,
    id: (m) => `${m[1]} (${m[2]})`,
  },
];

/** An added line that switches a resource off without deleting its block. */
export const IAC_DISABLE: readonly { globs: readonly string[]; pattern: RegExp; what: string }[] = [
  { globs: ['*.tf'], pattern: /^\s*count\s*=\s*0\s*(?:(?:#|\/\/).*)?$/, what: 'count = 0' },
  {
    globs: ['*.tf'],
    pattern: /^\s*for_each\s*=\s*(?:\{\s*\}|\[\s*\]|toset\(\s*\[\s*\]\s*\))/,
    what: 'an empty for_each',
  },
  { globs: ['*.bicep'], pattern: /=\s*if\s*\(\s*false\s*\)/, what: 'if (false)' },
];

/**
 * Formats that declare a resource by a type line, not a named block. A removed type line that is
 * not matched by an added one of the same type, anywhere in the diff, is a removed resource.
 */
export const IAC_TYPED: readonly {
  kind: string;
  globs: readonly string[];
  declaration: RegExp;
  id: (m: RegExpExecArray) => string;
}[] = [
  {
    kind: 'CloudFormation',
    globs: ['*.yaml', '*.yml', '*.json', '*.template'],
    declaration: /^\s*"?Type"?\s*:\s*["']?(AWS::[A-Za-z0-9]+::[A-Za-z0-9]+)/,
    id: (m) => m[1] as string,
  },
  {
    kind: 'Kubernetes',
    globs: ['*.yaml', '*.yml'],
    declaration: /^kind:\s*["']?([A-Z][A-Za-z]+)/,
    id: (m) => m[1] as string,
  },
];

/** The start of one test case, in the common JavaScript, Python, Go, JVM, Rust and Ruby forms. */
export const TEST_CASE: readonly RegExp[] = [
  /^\s*(?:it|test)\b[\w.]*\s*\(/,
  /^\s*(?:async\s+)?def\s+test_\w*\s*\(/,
  /^func\s+Test\w*\s*\(/,
  /^\s*@Test\b/,
  /^\s*#\[(?:tokio::)?test\]/,
  /^\s*(?:it|specify)\s+['"]/,
];

/** A line that checks something, in the common assertion styles. */
export const TEST_ASSERT: readonly RegExp[] = [
  /\bexpect\s*\(/,
  /\bassert\w*\s*[.(]/,
  /^\s*assert\s/,
  /\.should\b/,
  /\bt\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)\(/,
];

/** An assertion that cannot fail. */
export const TEST_TRIVIAL: readonly RegExp[] = [
  /\bexpect\(\s*(true|false|1|0)\s*\)\.(?:toBe|toEqual|toStrictEqual)\(\s*\1\s*\)/,
  /\bexpect\(\s*true\s*\)\.toBeTruthy\(\)/,
  /\bassert(?:\.ok)?\(\s*true\s*\)/,
  /^\s*assert\s+True\s*(?:#.*)?$/,
  /\bassert(?:True|Equal)\(\s*(?:True|1\s*,\s*1)\s*\)/,
];

/** Ways to skip a test, or to run only some (which skips the rest). */
export const TEST_SKIP: readonly RegExp[] = [
  /\b(?:it|test|describe|suite|context)\.(?:skip|only|todo|fixme|skipIf|runIf|fails)\b/,
  /(?<![.\w])(?:xit|xtest|xdescribe|xcontext|fit|fdescribe)\s*\(/,
  /@pytest\.mark\.(?:skip|skipif|xfail)\b/,
  /@(?:unittest\.)?(?:skip|skipIf|skipUnless|expectedFailure)\b/,
  /\bpytest\.skip\s*\(/,
  /\b[tb]\.Skip(?:f|Now)?\s*\(/,
  /@(?:Disabled|Ignore)\b/,
  /#\[ignore\]/,
];
