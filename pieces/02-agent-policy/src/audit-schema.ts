/** The actor name every record written by this piece carries. */
export const AUDIT_ACTOR = 'agent-policy';

/** Where the hook writes its log, relative to the project root, under a policy home (`.claude` or `.rollcage`). */
export const auditLogPath = (home: string): string => `${home}/audit/agent.audit.jsonl`;
