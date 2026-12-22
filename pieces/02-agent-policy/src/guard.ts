import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { globToRegExp, matchesAny } from '@adl/shared';
import { CORE_PROTECTED_PATHS } from './config.js';
import type { PolicyConfig } from './config.js';
import { parsePatch, patchPaths, PatchParseError } from './patch.js';
import { parseShell, ShellParseError } from './shell.js';
import type { Segment } from './shell.js';

export type Rule =
  | 'secret-read'
  | 'force-push'
  | 'skip-hooks'
  | 'external-code'
  | 'write-outside-repo'
  | 'protected-path'
  | 'network-allowlist'
  | 'unparseable'
  | 'invalid-input'
  | 'config-error'
  | 'audit-unavailable';

export interface Decision {
  allow: boolean;
  rule?: Rule;
  reason?: string;
  /** Path or host involved. Never file contents or command text. */
  target?: string;
}

export interface ToolCall {
  tool_name: string;
  tool_input: Record<string, unknown>;
  cwd: string;
}

export interface GuardContext {
  projectDir: string;
  home: string;
  config: PolicyConfig;
}

const ALLOW: Decision = { allow: true };

export function deny(rule: Rule, reason: string, target?: string): Decision {
  return { allow: false, rule, reason, ...(target ? { target } : {}) };
}

const WRITE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const FILE_TOOLS = new Set([...WRITE_TOOLS, 'Read', 'Grep', 'Glob']);

export const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** The one entry point: decide whether a tool call may run. Pure and deterministic. */
export function evaluate(call: ToolCall, ctx: GuardContext): Decision {
  const input = call.tool_input;
  if (FILE_TOOLS.has(call.tool_name)) return checkFileTool(call, ctx);
  switch (call.tool_name) {
    case 'Bash':
      return checkBash(input['command'], call.cwd, ctx, 0);
    case 'WebFetch':
      return checkWebFetch(str(input['url']), ctx);
    case 'WebSearch':
      return ctx.config.allow_web_search
        ? ALLOW
        : deny('network-allowlist', 'Web search is disabled by policy.');
    default:
      return ALLOW;
  }
}

// ---------- paths ----------

export function resolvePath(p: string, cwd: string, home: string): string {
  const expanded = p === '~' ? home : p.startsWith('~/') ? `${home}/${p.slice(2)}` : p;
  return isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
}

/**
 * The path with symlinks resolved, for the longest part of it that exists. A link inside the repo
 * that points at `.env`, `~/.ssh` or a protected file is judged by where it points.
 */
export function realPath(abs: string): string {
  let head = abs;
  const tail: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(head), ...tail);
    } catch {
      const parent = dirname(head);
      if (parent === head) return abs;
      tail.unshift(basename(head));
      head = parent;
    }
  }
}

/** The path as written and, if different, where it really points. */
const candidates = (abs: string): string[] => {
  const real = realPath(abs);
  return real === abs ? [abs] : [abs, real];
};

const matchesSecret = (p: string, ctx: GuardContext): boolean =>
  matchesAny(p, ctx.config.secret_paths) && !matchesAny(p, ctx.config.secret_exceptions);

function isSecretPath(abs: string, ctx: GuardContext): boolean {
  return candidates(abs).some((p) => matchesSecret(p, ctx));
}

/** The literal part of a glob, before its first wildcard. */
const globPrefix = (g: string): string => {
  const i = g.search(/[*?[]/);
  return i === -1 ? g : g.slice(0, i);
};

interface Resolved {
  writableDirs: string[];
  /** Protected globs as absolute patterns, each with the fixed directory it lives under. */
  protectedGlobs: { glob: string; fixed: string }[];
}

/** Per-context values that need the file system; built once, since the context does not change. */
const resolvedCache = new WeakMap<GuardContext, Resolved>();

function resolved(ctx: GuardContext): Resolved {
  let r = resolvedCache.get(ctx);
  if (r) return r;
  const writableDirs = [ctx.projectDir, ...ctx.config.allow_write_dirs]
    .map((d) => resolvePath(d, ctx.projectDir, ctx.home))
    .flatMap(candidates);
  // A pattern with a `/` is relative to the repo root (or `~` or absolute); a bare name such as
  // `CODEOWNERS` matches in any directory, like the secret globs. Absolute patterns also match
  // through a symlinked repo or home (macOS /tmp is /private/tmp).
  const globs = [...new Set([...CORE_PROTECTED_PATHS, ...ctx.config.protected_paths])].flatMap(
    (p) => {
      if (!p.includes('/') && !p.startsWith('~')) return [p];
      const abs = resolvePath(p, ctx.projectDir, ctx.home);
      const prefix = globPrefix(abs);
      // realpath drops a trailing slash; keep it, or `dir/**` would also match `dir-other`.
      const real = realPath(prefix) + (prefix.endsWith('/') && prefix !== '/' ? '/' : '');
      return real === prefix ? [abs] : [abs, real + abs.slice(prefix.length)];
    },
  );
  r = {
    writableDirs,
    protectedGlobs: globs.map((glob) => ({ glob, fixed: globPrefix(glob).replace(/\/$/, '') })),
  };
  resolvedCache.set(ctx, r);
  return r;
}

/**
 * File names the configured secret patterns would match (`*` becomes `x`), used to test wildcards.
 * `wild` marks names made from a wildcard pattern such as `*.pem`.
 */
const secretProbes = (ctx: GuardContext): { name: string; wild: boolean }[] =>
  ctx.config.secret_paths
    .filter((p) => !p.includes('/'))
    .map((p) => ({ name: p.replace(/[*?]/g, 'x'), wild: /[*?]/.test(p) }));

/**
 * True if a wildcard such as `.env*` or `*.pem` could expand to a secret file name.
 * A wildcard with no literal start (`*.yml`) is only compared with wildcard patterns, so that
 * `cat *.yml` is not blocked just because a file named `secrets.yml` could exist.
 */
function wildcardHitsSecret(token: string, ctx: GuardContext): boolean {
  if (!/[*?[]/.test(token)) return false;
  const glob = basename(token);
  // A bare `*` or `?` says nothing about which files are meant; require some literal text.
  if (glob.replace(/[*?[\]]/g, '').length < 2) return false;
  const re = globToRegExp(glob);
  const hasLiteralStart = glob.search(/[*?[]/) > 0;
  // Shell globs skip dotfiles unless the pattern itself starts with a dot.
  return secretProbes(ctx).some(
    (p) =>
      (p.wild || hasLiteralStart) &&
      (!p.name.startsWith('.') || glob.startsWith('.')) &&
      re.test(p.name) &&
      matchesSecret(`/x/${p.name}`, ctx),
  );
}

function insideDir(abs: string, dir: string): boolean {
  const rel = relative(dir, abs);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Writable only if the path as written and its real target both fall inside an allowed dir. */
function isWritable(abs: string, ctx: GuardContext): boolean {
  const dirs = resolved(ctx).writableDirs;
  return candidates(abs).every((p) => dirs.some((d) => insideDir(p, d)));
}

const isProtectedPath = (abs: string, ctx: GuardContext): boolean => {
  const globs = resolved(ctx).protectedGlobs.map((g) => g.glob);
  return candidates(abs).some((p) => matchesAny(p, globs));
};

/** True if `abs` is, or contains, the fixed part of a protected glob (`rm -rf .claude`). */
function containsProtectedPath(abs: string, ctx: GuardContext): boolean {
  const targets = candidates(abs);
  return resolved(ctx).protectedGlobs.some(
    ({ fixed }) => fixed.startsWith('/') && targets.some((t) => insideDir(fixed, t)),
  );
}

const denyProtected = (abs: string): Decision =>
  deny(
    'protected-path',
    'This file configures or implements the agent guardrails, so an agent may not change it. Ask a human to edit it themselves.',
    abs,
  );

const denySecret = (abs: string): Decision =>
  deny('secret-read', 'Secret and credential files are off limits to agents.', abs);
const denyOutside = (abs: string): Decision =>
  deny('write-outside-repo', 'Writing outside the repository is not allowed.', abs);

/** The token itself, plus the value after `=` for forms like `--env-file=.env`. */
const withValuePart = (t: string): string[] =>
  t.includes('=') ? [t, t.slice(t.indexOf('=') + 1)] : [t];

/** `~name/...`: another user's home directory, which this guard cannot resolve. */
const OTHER_USER_HOME = /^~[^/]/;

const SAFE_SINKS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr']);

function checkWritePath(token: string, cwd: string, ctx: GuardContext): Decision {
  if (token.includes('$') || OTHER_USER_HOME.test(token)) {
    return deny(
      'write-outside-repo',
      "The target path uses a variable, substitution or another user's home, so it cannot be checked. Use a literal path inside the repository.",
    );
  }
  const abs = resolvePath(token, cwd, ctx.home);
  if (isProtectedPath(abs, ctx)) return denyProtected(abs);
  if (SAFE_SINKS.has(abs) || isWritable(abs, ctx)) return ALLOW;
  return denyOutside(abs);
}

// ---------- file tools ----------

function checkFileTool(call: ToolCall, ctx: GuardContext): Decision {
  const input = call.tool_input;
  const raw = str(input['file_path']) ?? str(input['notebook_path']) ?? str(input['path']);
  if (raw) {
    const abs = resolvePath(raw, call.cwd, ctx.home);
    if (call.tool_name !== 'Glob' && isSecretPath(abs, ctx)) {
      return denySecret(abs);
    }
    if (WRITE_TOOLS.has(call.tool_name) && isProtectedPath(abs, ctx)) return denyProtected(abs);
    if (WRITE_TOOLS.has(call.tool_name) && !isWritable(abs, ctx)) return denyOutside(abs);
  }
  const glob = str(input['glob']);
  if (call.tool_name === 'Grep' && glob && wildcardHitsSecret(glob, ctx)) {
    return deny('secret-read', 'This search pattern would read secret files.', glob);
  }
  return ALLOW;
}

// ---------- shell ----------

const WRAPPERS = new Set([
  'sudo',
  'doas',
  'env',
  'command',
  'builtin',
  'nohup',
  'time',
  'timeout',
  'nice',
  'ionice',
  'exec',
  'stdbuf',
  'setsid',
  'xargs',
]);
/** Options that take a value, per wrapper. The value must be skipped or it looks like the command. */
const WRAPPER_VALUE_OPTS: Record<string, Set<string>> = {
  sudo: new Set(['-u', '-g', '-U', '-C', '-h', '-p', '-r', '-t', '-D']),
  doas: new Set(['-u', '-C']),
  env: new Set(['-u', '-C', '-S']),
  timeout: new Set(['-s', '-k', '--signal', '--kill-after']),
  nice: new Set(['-n', '--adjustment']),
  ionice: new Set(['-c', '-n', '-p', '-t']),
  xargs: new Set(['-I', '-n', '-P', '-L', '-s', '-d', '-E', '-a', '--arg-file', '--delimiter']),
};
const NO_VALUE_OPTS = new Set<string>();
export const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const OUTPUT_OPS = new Set(['>', '>>', '>|', '&>', '&>>']);
const NO_ARG_SECRET_CHECK = new Set([
  'ls',
  'stat',
  'test',
  '[',
  '[[',
  'cd',
  'pwd',
  'echo',
  'printf',
]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** The variable name in a `NAME=value` word. */
const assignKey = (w: string): string => w.slice(0, w.indexOf('='));

/** The command, its arguments, and the `NAME=value` words set for it (`X=1 env Y=2 git`). */
export function commandOf(words: string[]): { cmd: string; args: string[]; env: string[] } {
  const env: string[] = [];
  let k = 0;
  while (k < words.length) {
    const w = words[k] ?? '';
    if (ASSIGNMENT.test(w)) {
      env.push(w);
      k++;
    } else if (WRAPPERS.has(basename(w))) {
      const wrapper = basename(w);
      const valueOpts = WRAPPER_VALUE_OPTS[wrapper] ?? NO_VALUE_OPTS;
      k++;
      while (k < words.length) {
        const a = words[k] ?? '';
        if (a === '--') {
          k++;
          break;
        }
        if (valueOpts.has(a)) k += 2;
        else if (ASSIGNMENT.test(a)) env.push(words[k++] ?? '');
        else if (a.startsWith('-')) k++;
        else if (wrapper === 'timeout' && /^[0-9.]+[smhd]?$/.test(a)) k++;
        else break;
      }
    } else {
      break;
    }
  }
  return {
    cmd: k < words.length ? basename(words[k] ?? '') : '',
    args: words.slice(k + 1),
    env,
  };
}

function checkBash(raw: unknown, cwd: string, ctx: GuardContext, depth: number): Decision {
  if (typeof raw !== 'string') return deny('unparseable', 'The Bash command is missing.');
  let segments: Segment[];
  try {
    segments = parseShell(raw);
  } catch (error) {
    const why = error instanceof ShellParseError ? error.message : 'parse error';
    return deny('unparseable', `This shell command cannot be analyzed (${why}). Simplify it.`);
  }
  let dir = cwd;
  for (const seg of segments) {
    const { cmd, args, env } = commandOf(seg.words);
    const decision = checkSegment(seg, cmd, args, env, dir, ctx, depth);
    if (!decision.allow) return decision;
    if (cmd === 'cd') dir = args[0] ? resolvePath(args[0], dir, ctx.home) : ctx.home;
  }
  return ALLOW;
}

function checkSegment(
  seg: Segment,
  cmd: string,
  args: string[],
  env: string[],
  cwd: string,
  ctx: GuardContext,
  depth: number,
): Decision {
  for (const r of seg.redirects) {
    const secret = checkSecretToken(r.target, cwd, ctx);
    if (!secret.allow) return secret;
    if (OUTPUT_OPS.has(r.op)) {
      const write = checkWritePath(r.target, cwd, ctx);
      if (!write.allow) return write;
    }
  }
  // Before the empty-command return: a bare `HUSKY=0` has no command.
  const hookEnv = checkHookEnv(cmd, args, env);
  if (!hookEnv.allow) return hookEnv;
  if (!cmd) return ALLOW;

  if (depth < 3) {
    const script = shellScript(cmd, args);
    if (script !== undefined) {
      const inner = checkBash(script, cwd, ctx, depth + 1);
      if (!inner.allow) return inner;
    }
  }
  for (const words of findExecCommands(cmd, args)) {
    const inner = commandOf(words);
    const decision = checkSegment(
      { words, redirects: [] },
      inner.cmd,
      inner.args,
      inner.env,
      cwd,
      ctx,
      depth + 1,
    );
    if (!decision.allow) return decision;
  }
  const checks = [
    () => checkPatchCommand(seg, cmd, args, cwd, ctx),
    () => checkInlineCode(cmd, args, cwd, ctx),
    () => checkGitConfig(cmd, args),
    () => checkGitPush(cmd, args),
    () => checkSkipHooks(cmd, args),
    () => checkExternalCode(cmd, args),
    () => checkSecretArgs(cmd, args, cwd, ctx),
    () => checkWriteCommand(cmd, args, cwd, ctx),
    () => checkNetwork(cmd, args, ctx),
  ];
  for (const check of checks) {
    const decision = check();
    if (!decision.allow) return decision;
  }
  return ALLOW;
}

/** The commands that `find -exec`, `-execdir`, `-ok` and `-okdir` would run, up to `;` or `+`. */
function findExecCommands(cmd: string, args: string[]): string[][] {
  if (cmd !== 'find') return [];
  const found: string[][] = [];
  for (let i = 0; i < args.length; i++) {
    if (!['-exec', '-execdir', '-ok', '-okdir'].includes(args[i] ?? '')) continue;
    const end = args.findIndex((a, j) => j > i && (a === ';' || a === '+'));
    found.push(args.slice(i + 1, end === -1 ? args.length : end));
  }
  return found.filter((w) => w.length > 0);
}

/** True if a `find` deletes what it matches: `-delete`, or `-exec` of a removing command. */
function findRemoves(args: string[]): boolean {
  return (
    args.includes('-delete') ||
    findExecCommands('find', args).some((w) => {
      const { cmd } = commandOf(w);
      return REMOVE_ALL.has(cmd) || cmd === 'mv';
    })
  );
}

/** The script string for `sh -c "..."` or `eval ...`, if this is one. */
function shellScript(cmd: string, args: string[]): string | undefined {
  if (cmd === 'eval') return args.join(' ');
  if (!SHELLS.has(cmd)) return undefined;
  const i = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a));
  return i >= 0 ? args[i + 1] : undefined;
}

function checkSecretToken(token: string, cwd: string, ctx: GuardContext): Decision {
  if (!token || /\s/.test(token)) return ALLOW;
  for (const c of withValuePart(token)) {
    if (!c || c.includes('$')) continue;
    if (wildcardHitsSecret(c, ctx)) {
      return deny('secret-read', 'This pattern would read secret files.', c);
    }
    // For `~name/x` match the secret patterns against the part after the user's home.
    if (OTHER_USER_HOME.test(c)) {
      const abs = `/x${c.replace(/^~[^/]*/, '')}`;
      if (matchesSecret(abs, ctx)) return denySecret(abs);
      continue;
    }
    const abs = resolvePath(c, cwd, ctx.home);
    if (isSecretPath(abs, ctx)) return denySecret(abs);
  }
  return ALLOW;
}

function checkSecretArgs(cmd: string, args: string[], cwd: string, ctx: GuardContext): Decision {
  if (NO_ARG_SECRET_CHECK.has(cmd)) return ALLOW;
  for (const a of args) {
    if (a.startsWith('-') && !a.includes('=')) continue;
    const decision = checkSecretToken(a, cwd, ctx);
    if (!decision.allow) return decision;
  }
  return ALLOW;
}

// ---------- Codex apply_patch ----------

/** Deny a Codex patch that does not parse: the guard never half-checks a patch. */
export const denyPatch = (why: string): Decision =>
  deny('unparseable', `This patch cannot be analyzed (${why}), so it is blocked.`);

/**
 * Every path a Codex patch adds, updates, deletes or moves to, through the secret and write rules.
 * Shared by the `apply_patch` tool and by `apply_patch <<'EOF'` run as a shell command.
 */
export function checkPatch(text: unknown, cwd: string, ctx: GuardContext): Decision {
  if (typeof text !== 'string') return denyPatch('no patch text');
  let paths: string[];
  try {
    paths = patchPaths(parsePatch(text));
  } catch (error) {
    return denyPatch(error instanceof PatchParseError ? error.message : 'parse error');
  }
  for (const p of paths) {
    const decision = checkFileTool({ tool_name: 'Write', tool_input: { file_path: p }, cwd }, ctx);
    if (!decision.allow) return decision;
  }
  return ALLOW;
}

/** `apply_patch <<'EOF'` in a shell command: Codex intercepts it and applies the patch itself. */
function checkPatchCommand(
  seg: Segment,
  cmd: string,
  args: string[],
  cwd: string,
  ctx: GuardContext,
): Decision {
  if (cmd !== 'apply_patch' && cmd !== 'applypatch') return ALLOW;
  return checkPatch(seg.heredoc ?? args[0], cwd, ctx);
}

// ---------- inline interpreter code ----------

/** Interpreters and the options whose next argument is a program (`python -c '...'`). */
const JS_EVAL_OPTS = new Set(['-e', '--eval', '-p', '--print']);
const INLINE_CODE_OPTS: Record<string, Set<string>> = {
  python: new Set(['-c']),
  node: JS_EVAL_OPTS,
  nodejs: JS_EVAL_OPTS,
  bun: JS_EVAL_OPTS,
  deno: new Set(['eval']),
  perl: new Set(['-e', '-E']),
  ruby: new Set(['-e']),
  php: new Set(['-r']),
};
const CODE_PATH = /(?:~|\.{1,2})?\/?[\w.@-]+(?:\/[\w.@*-]+)*/g;
const CODE_URL = /[a-z][a-z0-9+.-]*:\/\/[^\s'"`)]+/gi;

/**
 * Inline programs (`python -c`, `node -e`) can read, write and connect without naming a shell
 * command. Scan their text for secret paths, protected paths and URLs. A heuristic: code that
 * builds a path or URL from pieces gets through, which is why the docs recommend a sandbox.
 */
function checkInlineCode(cmd: string, args: string[], cwd: string, ctx: GuardContext): Decision {
  // `python3.12` and `python3` use the `python` entry.
  const opts = INLINE_CODE_OPTS[cmd.replace(/[\d.]+$/, '')];
  if (!opts) return ALLOW;
  const programs = args.filter((_, i) => opts.has(args[i - 1] ?? ''));
  for (const code of programs) {
    const net = checkHosts(urlHosts(code.match(CODE_URL) ?? []), ctx);
    if (!net.allow) return net;
    for (const token of new Set(code.replace(CODE_URL, ' ').match(CODE_PATH))) {
      const secret = checkSecretToken(token, cwd, ctx);
      if (!secret.allow) return secret;
      if (!token.includes('/')) continue;
      const abs = resolvePath(token, cwd, ctx.home);
      if (isProtectedPath(abs, ctx)) return denyProtected(abs);
    }
  }
  return ALLOW;
}

// ---------- git ----------

/** Git config keys that make git run a command or send data somewhere. */
const GIT_EXEC_KEY =
  /^(alias\.|core\.(hookspath|sshcommand|fsmonitor|editor|pager|gitproxy|askpass)$|include\.|includeif\.|credential\.|url\.|remote\.[^.]+\.(url|pushurl|uploadpack|receivepack)$|protocol\.)/i;

const GIT_CONFIG_READ = /^--(get|get-all|get-regexp|list|show-origin|show-scope|name-only)$|^-l$/;

function denyGitConfig(key: string): Decision {
  return deny(
    'protected-path',
    'This git setting can run commands outside the guard or redirect where git connects. Ask a human to set it.',
    key,
  );
}

/** `git -c alias.p='!sh ...' p` and `git config core.hooksPath x` run code the guard never sees. */
function checkGitConfig(cmd: string, args: string[]): Decision {
  if (cmd !== 'git') return ALLOW;
  const { sub, rest, configKeys } = gitSubcommand(args);
  const oneOff = configKeys.find((k) => GIT_EXEC_KEY.test(k));
  if (oneOff) return denyGitConfig(oneOff);
  if (sub !== 'config') return ALLOW;
  if (rest.some((a) => GIT_CONFIG_READ.test(a))) return ALLOW;
  const pos = rest.filter((a) => !a.startsWith('-'));
  // `git config set <key> <value>` (git 2.46+) or `git config <key> <value>`.
  const [key, value] = pos[0] === 'set' || pos[0] === 'unset' ? [pos[1], pos[2] ?? ''] : pos;
  const writes = value !== undefined || rest.some((a) => /^--(unset|add|replace-all)/.test(a));
  return key && writes && GIT_EXEC_KEY.test(key) ? denyGitConfig(key) : ALLOW;
}

const GIT_VALUE_OPTS = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--exec-path',
]);

/** The git subcommand, its arguments, and the keys of any `-c key=value` global options. */
function gitSubcommand(args: string[]): { sub: string; rest: string[]; configKeys: string[] } {
  const configKeys: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? '';
    if (a === '-c') configKeys.push(assignKey(`${args[i + 1] ?? ''}=`));
    if (GIT_VALUE_OPTS.has(a)) i++;
    else if (!a.startsWith('-')) return { sub: a, rest: args.slice(i + 1), configKeys };
  }
  return { sub: '', rest: [], configKeys };
}

function checkGitPush(cmd: string, args: string[]): Decision {
  if (cmd !== 'git') return ALLOW;
  const { sub, rest } = gitSubcommand(args);
  if (sub !== 'push') return ALLOW;
  const forced = rest.some(
    (a) =>
      a === '--force' ||
      a === '--mirror' ||
      a.startsWith('--force-with-lease') ||
      a === '--force-if-includes' ||
      /^-[A-Za-z]*f[A-Za-z]*$/.test(a) ||
      (a.startsWith('+') && a.length > 1),
  );
  return forced
    ? deny('force-push', 'Force-pushing is not allowed. A human must rewrite shared history.')
    : ALLOW;
}

const denySkipHooks = (what: string): Decision =>
  deny(
    'skip-hooks',
    'Skipping git hooks is not allowed. Fix what the hook reports, or ask a human to commit.',
    what,
  );

/** `--no-verify` and the unique abbreviations git accepts for it (`--no-veri`, `--no-verif`). */
const isNoVerify = (a: string): boolean => a.length >= 9 && '--no-verify'.startsWith(a);

/** `git commit` short options whose value is the next argument unless attached (`-m msg`, `-mmsg`). */
const COMMIT_VALUE_SHORTS = new Set(['m', 'F', 'c', 'C', 't']);
/** `git commit` short options whose optional value can only be attached (`-S<keyid>`, `-uno`). */
const COMMIT_ATTACHED_SHORTS = new Set(['S', 'u']);

/** True if `git commit` options ask for `-n` (`--no-verify`), alone or in a cluster such as `-anm`. */
function commitHasShortN(opts: string[]): boolean {
  for (let i = 0; i < opts.length; i++) {
    const a = opts[i] ?? '';
    if (!/^-[A-Za-z]/.test(a)) continue;
    for (const ch of a.slice(1)) {
      if (ch === 'n') return true;
      if (COMMIT_ATTACHED_SHORTS.has(ch)) break;
      if (COMMIT_VALUE_SHORTS.has(ch)) {
        if (a.endsWith(ch)) i++; // `-m msg`: skip the message.
        break;
      }
    }
  }
  return false;
}

/**
 * `git commit --no-verify` / `-n`, `git push --no-verify`, and the same flag on merge, rebase,
 * am and the rest: each skips the pre-commit, commit-msg or pre-push hooks that run the local
 * secret and policy checks.
 */
function checkSkipHooks(cmd: string, args: string[]): Decision {
  if (cmd !== 'git') return ALLOW;
  const { sub, rest } = gitSubcommand(args);
  const end = rest.indexOf('--');
  const opts = end === -1 ? rest : rest.slice(0, end);
  if (opts.some(isNoVerify)) return denySkipHooks(`git ${sub} --no-verify`);
  return sub === 'commit' && commitHasShortN(opts) ? denySkipHooks('git commit -n') : ALLOW;
}

/** Commands that only print or search text, so a flag-shaped argument is data, not a flag. */
const TEXT_ONLY = new Set(['echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg']);
/** tsc's flag in any case, with an optional `=value`. */
const RUN_EXTERNAL_CODE = /^--runexternalcode(?:=(.*))?$/i;

/**
 * `tsc --runExternalCode` (TypeScript 7.1+) runs the content mappers that tsconfig.json lists,
 * which are third-party programs. Blocked on any command, so `npx tsc`, `pnpm exec tsc` and
 * `npm run typecheck -- --runExternalCode` are covered too. tsc reads option names in any case,
 * and `--runExternalCode false` turns it off, so that stays allowed.
 */
function checkExternalCode(cmd: string, args: string[]): Decision {
  if (TEXT_ONLY.has(cmd)) return ALLOW;
  const on = args.some((a, i) => {
    const m = RUN_EXTERNAL_CODE.exec(a);
    return m !== null && (m[1] ?? args[i + 1])?.toLowerCase() !== 'false';
  });
  if (!on) return ALLOW;
  return deny(
    'external-code',
    'Running content mappers (tsc --runExternalCode) is not allowed. A human runs external code.',
    '--runExternalCode',
  );
}

/** Environment variables that switch hook managers off (husky, lefthook). */
const HOOK_OFF_ENV = new Set(['HUSKY', 'HUSKY_SKIP_HOOKS', 'LEFTHOOK', 'LEFTHOOK_EXCLUDE']);
/** Environment variables that point git at a whole config file the guard never reads. */
const GIT_CONFIG_FILE_ENV = new Set(['GIT_CONFIG', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM']);
const EXPORTS = new Set(['export', 'declare', 'typeset', 'readonly']);

/**
 * The config keys an environment sets for git: `GIT_CONFIG_KEY_<n>=key` and
 * `GIT_CONFIG_PARAMETERS="'key'='value'"` do what `git -c key=value` does.
 */
function envConfigKeys(assigns: string[]): string[] {
  return assigns.flatMap((w) => {
    const value = w.slice(w.indexOf('=') + 1);
    if (/^GIT_CONFIG_KEY_\d+=/.test(w)) return [value];
    if (w.startsWith('GIT_CONFIG_PARAMETERS=')) {
      return [...value.matchAll(/'([^']*)'=/g)].map((m) => m[1] ?? '');
    }
    return [];
  });
}

/**
 * `HUSKY=0 git commit`, `env SKIP=lint git commit`, `export HUSKY=0`: variables set for a command
 * or exported. Words after the command are arguments, so `git commit -m "HUSKY=0"` is left alone.
 */
function checkHookEnv(cmd: string, args: string[], env: string[]): Decision {
  const exported = EXPORTS.has(cmd);
  const assigns = exported ? [...env, ...args.filter((a) => ASSIGNMENT.test(a))] : env;
  // pre-commit's `SKIP` is a generic name, so it only counts next to git or when exported.
  const skipCounts = cmd === '' || cmd === 'git' || exported;
  const off = assigns
    .map(assignKey)
    .find((k) => HOOK_OFF_ENV.has(k) || (k === 'SKIP' && skipCounts));
  if (off) return denySkipHooks(off);
  const file = assigns.map(assignKey).find((k) => GIT_CONFIG_FILE_ENV.has(k));
  if (file) return denyGitConfig(file);
  const key = envConfigKeys(assigns).find((k) => GIT_EXEC_KEY.test(k));
  return key ? denyGitConfig(key) : ALLOW;
}

// ---------- writes from shell commands ----------

const WRITE_ALL = new Set([
  'rm',
  'mv',
  'touch',
  'mkdir',
  'rmdir',
  'tee',
  'truncate',
  'shred',
  'unlink',
]);
const WRITE_AFTER_FIRST = new Set(['chmod', 'chown', 'chgrp']);
const WRITE_LAST = new Set(['cp', 'install', 'ln', 'rsync']);
/** Commands that delete or move away their operands (`mv` keeps its last one, the destination). */
const REMOVE_ALL = new Set(['rm', 'rmdir', 'unlink', 'shred']);

const positionals = (args: string[]): string[] => args.filter((a) => !a.startsWith('-'));

function checkWriteCommand(cmd: string, args: string[], cwd: string, ctx: GuardContext): Decision {
  let targets: string[] = [];
  if (WRITE_ALL.has(cmd)) targets = positionals(args);
  else if (WRITE_AFTER_FIRST.has(cmd)) targets = positionals(args).slice(1);
  else if (WRITE_LAST.has(cmd)) targets = positionals(args).slice(-1);
  else if (cmd === 'dd') targets = args.filter((a) => a.startsWith('of=')).map((a) => a.slice(3));
  else if (cmd === 'sed' && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a === '--in-place')) {
    // BSD sed takes an empty backup suffix as a separate argument (`sed -i '' ...`); skip it.
    const pos = positionals(args).filter((a) => a !== '');
    targets = args.some((a) => a === '-e' || a === '-f') ? pos : pos.slice(1);
  } else if (cmd === 'git') {
    const { sub, rest } = gitSubcommand(args);
    if (sub === 'clone') targets = positionals(rest).slice(1, 2);
  }
  // An rsync destination like `host:path` is remote; the network rule checks the host.
  const local = cmd === 'rsync' ? targets.filter((t) => !SCP_HOST.test(t)) : targets;
  for (const t of local) {
    const decision = checkWritePath(t, cwd, ctx);
    if (!decision.allow) return decision;
  }
  // Removing or moving a directory takes the protected files inside it too.
  const removed = REMOVE_ALL.has(cmd)
    ? positionals(args)
    : cmd === 'mv'
      ? positionals(args).slice(0, -1)
      : [];
  for (const t of removed) {
    const abs = resolvePath(t, cwd, ctx.home);
    if (containsProtectedPath(abs, ctx)) return denyProtected(abs);
  }
  // `find <start> -delete` or `-exec rm {}` reaches every file under its start paths.
  if (cmd === 'find' && findRemoves(args)) {
    const firstExpr = args.findIndex((a) => /^[-(!]/.test(a));
    const starts = firstExpr === -1 ? args : args.slice(0, firstExpr);
    for (const t of starts.length ? starts : ['.']) {
      const abs = resolvePath(t, cwd, ctx.home);
      if (containsProtectedPath(abs, ctx)) return denyProtected(abs);
    }
  }
  return ALLOW;
}

// ---------- network ----------

const URL_HOST = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]*@)?(\[[^\]]+\]|[^/:?#\s]+)/i;
const SCP_HOST = /^(?:[^@/\s:]+@)?([A-Za-z0-9._-]+):(?!\/\/)/;
const GIT_SCP_HOST = /^[^@/\s:]+@([A-Za-z0-9._-]+):/;
const HTTP_TOOLS = new Set(['curl', 'wget', 'http', 'https', 'xh', 'aria2c']);
const RAW_TOOLS = new Set(['nc', 'ncat', 'netcat', 'telnet', 'socat']);
const SSH_TOOLS = new Set(['ssh', 'sftp']);
const SSH_VALUE_OPTS = new Set([
  '-p',
  '-i',
  '-o',
  '-l',
  '-F',
  '-J',
  '-L',
  '-R',
  '-D',
  '-b',
  '-c',
  '-E',
  '-m',
  '-w',
  '-W',
  '-S',
  '-B',
]);
const RAW_VALUE_OPTS = new Set(['-p', '-w', '-s', '-i', '-q']);
const GIT_NET_SUBS = new Set([
  'clone',
  'fetch',
  'pull',
  'push',
  'ls-remote',
  'remote',
  'submodule',
]);

function urlHosts(args: string[]): string[] {
  const hosts: string[] = [];
  for (const a of args) {
    for (const part of withValuePart(a)) {
      const m = URL_HOST.exec(part);
      if (m?.[1]) hosts.push(m[1]);
    }
  }
  return hosts;
}

function firstPositional(args: string[], valueOpts: Set<string>): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? '';
    if (valueOpts.has(a)) i++;
    else if (!a.startsWith('-')) return a;
  }
  return undefined;
}

export function hostAllowed(host: string, ctx: GuardContext): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (ctx.config.allow_loopback && ['localhost', '127.0.0.1', '::1'].includes(h)) return true;
  return ctx.config.allowed_hosts.some((p) => {
    const pattern = p.toLowerCase();
    return pattern.startsWith('*.') ? h.endsWith(pattern.slice(1)) : h === pattern;
  });
}

function denyHost(host: string): Decision {
  return deny('network-allowlist', 'This host is not on the allowed list.', host);
}

function checkHosts(hosts: string[], ctx: GuardContext): Decision {
  const bad = hosts.find((h) => !hostAllowed(h, ctx));
  return bad === undefined ? ALLOW : denyHost(bad);
}

function undeterminable(cmd: string): Decision {
  return deny(
    'network-allowlist',
    `${cmd}: the destination host cannot be determined. Use a full URL.`,
  );
}

/** Allow one host if it is known and listed; deny if the command's host could not be found. */
function checkHost(cmd: string, host: string | undefined, ctx: GuardContext): Decision {
  return host ? checkHosts([host], ctx) : undeterminable(cmd);
}

function checkNetwork(cmd: string, args: string[], ctx: GuardContext): Decision {
  if (HTTP_TOOLS.has(cmd)) {
    const hosts = urlHosts(args);
    return hosts.length === 0 ? undeterminable(cmd) : checkHosts(hosts, ctx);
  }
  if (RAW_TOOLS.has(cmd)) {
    const tcp = args.map((a) => /^(?:TCP|UDP)[46]?:([^:]+)/i.exec(a)?.[1]).find(Boolean);
    const host = tcp ?? (cmd === 'socat' ? undefined : firstPositional(args, RAW_VALUE_OPTS));
    return checkHost(cmd, host, ctx);
  }
  if (SSH_TOOLS.has(cmd)) {
    const target = firstPositional(args, SSH_VALUE_OPTS);
    const host = target?.replace(/^[^@]*@/, '').replace(/:.*$/, '');
    return checkHost(cmd, host, ctx);
  }
  if (cmd === 'scp' || cmd === 'rsync') {
    const hosts = [
      ...urlHosts(args),
      ...args.filter((a) => !a.startsWith('-')).flatMap((a) => SCP_HOST.exec(a)?.[1] ?? []),
    ];
    return checkHosts(hosts, ctx);
  }
  if (cmd === 'git') {
    const { sub, rest } = gitSubcommand(args);
    if (!GIT_NET_SUBS.has(sub)) return ALLOW;
    const hosts = [...urlHosts(rest), ...rest.flatMap((a) => GIT_SCP_HOST.exec(a)?.[1] ?? [])];
    return checkHosts(hosts, ctx);
  }
  return ALLOW;
}

function checkWebFetch(raw: string | undefined, ctx: GuardContext): Decision {
  let url: URL;
  try {
    url = new URL(raw ?? '');
  } catch {
    return deny('network-allowlist', 'WebFetch needs a valid URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return deny('network-allowlist', 'Only http and https URLs are allowed.');
  }
  return hostAllowed(url.hostname, ctx) ? ALLOW : denyHost(url.hostname);
}
