import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AuditLogger, sha256Hex } from '@adl/shared';
import { detectAgent, policyHome, projectDirFor } from './agents.js';
import type { Agent } from './agents.js';
import { AUDIT_ACTOR, auditLogPath } from './audit-schema.js';
import { hookFindings, START_EVENT } from './check.js';
import { loadPolicyConfig } from './config.js';
import type { HookDeps } from './hook.js';

/** Set by the bundler (scripts/build.mjs) from the release version; absent when run from source. */
declare const __ROLLCAGE_VERSION__: string | undefined;
export const VERSION =
  typeof __ROLLCAGE_VERSION__ === 'string' ? `v${__ROLLCAGE_VERSION__}` : 'dev';

/** What the agent shows the developer and tells the model when a session starts. */
export interface SessionStartOutput {
  systemMessage: string;
  hookSpecificOutput: { hookEventName: typeof START_EVENT; additionalContext: string };
}

const MODEL_NOTE =
  'The Rollcage agent policy guard is active in this project: every tool call is checked against policy/AI_CODING_AGENT_POLICY.md and blocked calls are logged. Do not try to work around a block; tell the user what was blocked.';

function payloadOf(stdin: string): { cwd?: string; session_id?: string; source?: string } {
  try {
    const parsed: unknown = JSON.parse(stdin);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * The SessionStart hook. Claude Code, Codex, Qwen Code and Gemini CLI all run project hooks only
 * when the session opens in that project, and none of them says when no hooks were loaded. This
 * prints one line at the top of the session, before any tool call, saying the guard is loaded and
 * which policy it enforces, or what is wrong with it. It reports the same problems `check` does
 * for the pre-tool hook wiring, and writes a `session-start` audit record, so `audit reconcile`
 * can tell a session that started with the guard from one that did not.
 *
 * A session start cannot be blocked, so this never fails: problems go into the message.
 */
export function runSessionStart(stdin: string, deps: HookDeps): SessionStartOutput {
  const payload = payloadOf(stdin);
  const agent: Agent = deps.agent ?? detectAgent({ tool_name: '' }, deps.env);
  const projectDir = projectDirFor(deps.env, payload.cwd ?? process.cwd());
  const { home, conflict } = policyHome(projectDir);
  const configPath = `${home}/agent-policy.yml`;
  const auditRel = auditLogPath(home);
  const problems: string[] = [];

  let fingerprint = 'defaults';
  if (conflict) {
    problems.push(
      'both .rollcage/agent-policy.yml and .claude/agent-policy.yml exist, so every call is blocked',
    );
  } else {
    const path = join(projectDir, configPath);
    const text = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
    try {
      loadPolicyConfig(text);
      if (text !== undefined) {
        fingerprint = `${configPath} sha256:${sha256Hex(text).slice(0, 12)}`;
      }
    } catch {
      problems.push(`${configPath} is invalid, so every call is blocked`);
    }
  }
  problems.push(...hookFindings(projectDir, agent).map((f) => f.message));

  // Problems so far decide the record; an audit write failure below only adds to the message.
  const loaded = problems.length === 0;
  try {
    new AuditLogger(deps.env['AGENT_POLICY_AUDIT'] ?? join(projectDir, auditRel), deps.now).append({
      actor: AUDIT_ACTOR,
      action: 'session-start',
      decision: loaded ? 'loaded' : 'not-ready',
      input: payload,
      detail: {
        session: payload.session_id ?? null,
        source: payload.source ?? null,
        agent,
        version: VERSION,
        policy: fingerprint,
      },
    });
  } catch (error) {
    problems.push(`the audit log ${auditRel} cannot be written (${String(error)})`);
  }

  const systemMessage =
    problems.length === 0
      ? `Rollcage guard loaded (${VERSION}, ${agent}): policy ${fingerprint}; every tool call is checked and logged to ${auditRel}.`
      : `Rollcage guard NOT ready (${VERSION}, ${agent}): ${problems.join('; ')}. Run \`agent-policy check\`.`;
  return {
    systemMessage,
    hookSpecificOutput: { hookEventName: START_EVENT, additionalContext: MODEL_NOTE },
  };
}
