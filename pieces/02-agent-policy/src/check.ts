import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Finding {
  id: string;
  message: string;
}

/** Text that must appear in a hook command, so an unrelated command does not count. */
const HOOK_MARKER = 'agent-policy';

export interface CheckOptions {
  policyPath?: string;
}

interface HookGroup {
  matcher?: unknown;
  hooks?: { command?: unknown; onFailure?: unknown }[];
}

/** A matcher that selects every tool: `*`, empty or absent. */
const matchesAllTools = (g: HookGroup): boolean =>
  g.matcher === undefined || g.matcher === '' || g.matcher === '*';

/**
 * True if a hook group runs `marker`; with `strict`, the group must also match every tool and the
 * hook must block when it fails.
 */
const hasHook = (groups: unknown, marker: string, strict = false): boolean =>
  Array.isArray(groups) &&
  (groups as HookGroup[]).some(
    (g) =>
      (!strict || matchesAllTools(g)) &&
      g.hooks?.some(
        (h) =>
          typeof h.command === 'string' &&
          h.command.includes(marker) &&
          (!strict || h.onFailure === 'block'),
      ),
  );

/** Verify a repository has the policy file and the Claude Code guardrail settings. */
export function checkRepo(root: string, opts: CheckOptions = {}): Finding[] {
  const policyPath = opts.policyPath ?? 'policy/AI_CODING_AGENT_POLICY.md';
  const marker = HOOK_MARKER;
  const findings: Finding[] = [];

  const policy = join(root, policyPath);
  if (!existsSync(policy)) {
    findings.push({ id: 'policy-missing', message: `${policyPath} is missing.` });
  } else if (!/^#\s+\S/m.test(readFileSync(policy, 'utf8'))) {
    findings.push({ id: 'policy-empty', message: `${policyPath} has no content.` });
  }

  const settingsPath = join(root, '.claude', 'settings.json');
  if (!existsSync(settingsPath)) {
    findings.push({ id: 'settings-missing', message: '.claude/settings.json is missing.' });
    return findings;
  }
  let settings: {
    hooks?: Record<string, unknown>;
    permissions?: { deny?: unknown };
    disableAllHooks?: unknown;
  };
  try {
    settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as typeof settings;
  } catch {
    findings.push({ id: 'settings-invalid', message: '.claude/settings.json is not valid JSON.' });
    return findings;
  }

  if (!hasHook(settings.hooks?.['PreToolUse'], marker)) {
    findings.push({ id: 'hook-pre-missing', message: `No PreToolUse hook runs ${marker}.` });
  } else if (!hasHook(settings.hooks?.['PreToolUse'], marker, true)) {
    // Without onFailure "block", a missing or crashing hook is a non-blocking error and the call
    // runs. A narrower matcher (say `Bash`) leaves the other tools unguarded.
    findings.push({
      id: 'hook-pre-not-blocking',
      message: `The PreToolUse hook for ${marker} must match every tool ("matcher": "*") and set "onFailure": "block", or calls get through.`,
    });
  }
  if (!hasHook(settings.hooks?.['PostToolUse'], marker)) {
    findings.push({ id: 'hook-post-missing', message: `No PostToolUse hook runs ${marker}.` });
  }
  if (settings.disableAllHooks === true) {
    findings.push({ id: 'hooks-disabled', message: 'disableAllHooks is true.' });
  } else if (settings.disableAllHooks !== false) {
    // Unset here, a `disableAllHooks: true` in the developer's user settings turns the hooks off.
    findings.push({
      id: 'hooks-disable-not-pinned',
      message:
        'Set "disableAllHooks": false in .claude/settings.json, or a user-level setting can switch the hooks off.',
    });
  }

  const deny = Array.isArray(settings.permissions?.deny)
    ? (settings.permissions.deny as unknown[]).filter((d): d is string => typeof d === 'string')
    : [];
  if (!deny.some((d) => d.startsWith('Read(') && d.includes('.env'))) {
    findings.push({
      id: 'deny-secret-read',
      message: 'permissions.deny has no Read rule for .env files.',
    });
  }
  if (!deny.some((d) => /^Bash\(git push\b.*(--force|-f)/.test(d))) {
    findings.push({
      id: 'deny-force-push',
      message: 'permissions.deny has no rule for git push --force.',
    });
  }
  return findings;
}
