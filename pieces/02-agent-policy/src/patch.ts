/**
 * Parser for the patch format of OpenAI Codex's `apply_patch` tool. The guard only needs the paths
 * a patch touches, but it parses the whole grammar so that any patch it cannot read is denied
 * rather than half-checked. Grammar:
 *
 *   *** Begin Patch
 *   *** Add File: <path>        then lines starting with `+`
 *   *** Delete File: <path>
 *   *** Update File: <path>
 *   *** Move to: <path>         optional, right after Update File
 *   @@ ...                      hunks of ` `, `-`, `+` lines; `*** End of File` may close one
 *   *** End Patch
 */

export type PatchOp =
  | { kind: 'add'; path: string }
  | { kind: 'delete'; path: string }
  | { kind: 'update'; path: string; moveTo?: string };

export class PatchParseError extends Error {}

const HEADER = /^\*\*\* (Add File|Delete File|Update File|Move to): (.*)$/;
/** A heredoc wrapper (`<<'EOF'` ... `EOF`) that Codex also accepts around the patch. */
const HEREDOC_START = /^<<-?\s*(['"]?)(\w+)\1$/;

function cleanPath(raw: string, line: number): string {
  const path = raw.trim();
  if (!path || path.includes('\0'))
    throw new PatchParseError(`line ${line}: empty or invalid path`);
  return path;
}

/** Every operation in a patch, in order. Throws PatchParseError on anything outside the grammar. */
export function parsePatch(text: string): PatchOp[] {
  let lines = text.replace(/\r\n/g, '\n').split('\n');
  // Leading and trailing blank lines are allowed; nothing else outside the markers is.
  while (lines.length > 0 && lines[0]?.trim() === '') lines.shift();
  while (lines.length > 0 && lines.at(-1)?.trim() === '') lines.pop();
  const heredoc = HEREDOC_START.exec(lines[0]?.trim() ?? '');
  if (heredoc && lines.at(-1)?.trim() === heredoc[2]) lines = lines.slice(1, -1);
  if (lines[0]?.trim() !== '*** Begin Patch') {
    throw new PatchParseError('the patch does not start with "*** Begin Patch"');
  }
  if (lines.length < 2 || lines.at(-1)?.trim() !== '*** End Patch') {
    throw new PatchParseError('the patch does not end with "*** End Patch"');
  }

  const ops: PatchOp[] = [];
  let current: PatchOp | undefined;
  /** True right after an Update File header, the only place a Move to may appear. */
  let canMove = false;
  for (let i = 1; i < lines.length - 1; i++) {
    const line = lines[i] ?? '';
    const n = i + 1;
    // Markers are matched on the trimmed line, so an indented header cannot hide a file from the
    // guard if Codex's own parser is lenient about whitespace.
    const marker = line.trim();
    const header = HEADER.exec(marker);
    if (header) {
      const [, kind, raw = ''] = header;
      const path = cleanPath(raw, n);
      if (kind === 'Move to') {
        if (!canMove || current?.kind !== 'update') {
          throw new PatchParseError(`line ${n}: "Move to" must follow "Update File"`);
        }
        current.moveTo = path;
        canMove = false;
        continue;
      }
      current =
        kind === 'Add File'
          ? { kind: 'add', path }
          : kind === 'Delete File'
            ? { kind: 'delete', path }
            : { kind: 'update', path };
      ops.push(current);
      canMove = current.kind === 'update';
      continue;
    }
    canMove = false;
    if (marker.startsWith('***')) {
      if (marker === '*** End of File' && current?.kind === 'update') continue;
      throw new PatchParseError(`line ${n}: unknown patch marker`);
    }
    if (!current) throw new PatchParseError(`line ${n}: content before the first file header`);
    if (current.kind === 'add' && !line.startsWith('+')) {
      throw new PatchParseError(`line ${n}: an added file's lines must start with "+"`);
    }
    if (current.kind === 'delete') {
      throw new PatchParseError(`line ${n}: a deleted file has no content`);
    }
    if (current.kind === 'update' && !/^(?:@@|[ +-]|$)/.test(line)) {
      throw new PatchParseError(`line ${n}: not a hunk line`);
    }
  }
  if (ops.length === 0) throw new PatchParseError('the patch changes no files');
  return ops;
}

/** Every path a patch writes, creates, deletes or moves a file to. */
export function patchPaths(ops: PatchOp[]): string[] {
  return ops.flatMap((op) =>
    op.kind === 'update' && op.moveTo ? [op.path, op.moveTo] : [op.path],
  );
}
