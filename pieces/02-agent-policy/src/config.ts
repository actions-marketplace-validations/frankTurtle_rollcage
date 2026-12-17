import { parseYamlConfig } from '@adl/shared';
import { z } from 'zod';

const DEFAULT_SECRET_PATHS = [
  '.env',
  '.env.*',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'credentials',
  'credentials.json',
  'secrets.json',
  'secrets.yml',
  'secrets.yaml',
  '.npmrc',
  '.netrc',
  '.pgpass',
  '*.tfstate',
  '*.tfstate.backup',
  '**/.aws/**',
  '**/.ssh/**',
  '**/.gnupg/**',
  '**/.kube/config',
  '**/.docker/config.json',
];

const DEFAULT_PROTECTED_PATHS = [
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.claude/agent-policy.yml',
  'pieces/02-agent-policy/src/**',
];

/**
 * Always protected, whatever `protected_paths` says: the files that switch the guard off or
 * replace it, the audit trail, and git hooks and config, which run code outside the guard's view.
 * User settings are listed because a user-level switch (`disableAllHooks: true`, Codex's
 * `[features] hooks = false`, a hook trust or approval record) wins over a project file that does
 * not set it. Every supported agent's project and user configuration is here, whichever agent the
 * repository uses: an agent may not edit another agent's hooks either.
 */
export const CORE_PROTECTED_PATHS = [
  // Claude Code
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.claude/agent-policy.yml',
  '.claude/hooks/**',
  '.claude/audit/**',
  '~/.claude/settings.json',
  '~/.claude/settings.local.json',
  // The agent-neutral policy home (config, hook, audit log), and the installer's record of which
  // agents `check` must verify.
  '.rollcage/**',
  '.rollcage.json',
  // OpenAI Codex CLI: hooks.json, config.toml (feature switch), hook trust.
  '.codex/**',
  '~/.codex/**',
  // Qwen Code: settings (disableAllHooks), project hook approvals, folder trust.
  '.qwen/**',
  '~/.qwen/settings*.json',
  '~/.qwen/hookApprovals.json',
  '~/.qwen/trustedFolders.json',
  // Gemini CLI: settings (hooksConfig), trusted hooks, folder trust.
  '.gemini/**',
  '~/.gemini/settings*.json',
  '~/.gemini/trusted_hooks.json',
  '~/.gemini/trustedFolders.json',
  // Exported trail, git hooks and config.
  '.agent-audit/**',
  '.git/hooks/**',
  '.git/config',
];

const DEFAULT_SECRET_EXCEPTIONS = ['.env.example', '.env.sample', '.env.template', '*.pub'];

const DEFAULT_HOSTS = [
  'github.com',
  'api.github.com',
  'raw.githubusercontent.com',
  'docs.github.com',
  'registry.npmjs.org',
  'pypi.org',
  'files.pythonhosted.org',
  'code.claude.com',
  'docs.claude.com',
  'platform.claude.com',
  'api.anthropic.com',
];

const ConfigSchema = z
  .object({
    allowed_hosts: z.array(z.string().min(1)).default(DEFAULT_HOSTS),
    allow_loopback: z.boolean().default(true),
    allow_write_dirs: z.array(z.string().min(1)).default(['/tmp', '/private/tmp', '~/.claude']),
    secret_paths: z.array(z.string().min(1)).default(DEFAULT_SECRET_PATHS),
    protected_paths: z.array(z.string().min(1)).default(DEFAULT_PROTECTED_PATHS),
    secret_exceptions: z.array(z.string().min(1)).default(DEFAULT_SECRET_EXCEPTIONS),
    allow_web_search: z.boolean().default(true),
    audit_required: z.boolean().default(true),
  })
  .strict();

export type PolicyConfig = z.infer<typeof ConfigSchema>;

/** Parse agent-policy.yml text. Empty text gives the defaults; unknown keys are errors. */
export function loadPolicyConfig(yamlText?: string): PolicyConfig {
  return parseYamlConfig(ConfigSchema, yamlText);
}
