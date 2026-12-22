export interface FileOpts {
  status?: 'added' | 'deleted' | 'modified';
  /** Old path, for a rename. */
  from?: string;
  /** First line of the hunk in both files. Default 1. */
  start?: number;
}

/**
 * One file's section of a unified diff. `body` lines carry their own prefix: `+`, `-` or a space.
 * An empty body gives a section with no hunk (a pure rename).
 */
export function file(path: string, body: string[], opts: FileOpts = {}): string {
  const from = opts.from ?? path;
  const start = opts.start ?? 1;
  const olds = body.filter((l) => !l.startsWith('+')).length;
  const news = body.filter((l) => !l.startsWith('-')).length;
  const lines = [`diff --git a/${from} b/${path}`];
  if (opts.status === 'added') lines.push('new file mode 100644');
  if (opts.status === 'deleted') lines.push('deleted file mode 100644');
  if (opts.from) lines.push('similarity index 90%', `rename from ${from}`, `rename to ${path}`);
  if (body.length > 0) {
    lines.push(
      opts.status === 'added' ? '--- /dev/null' : `--- a/${from}`,
      opts.status === 'deleted' ? '+++ /dev/null' : `+++ b/${path}`,
      `@@ -${olds === 0 ? 0 : start},${olds} +${news === 0 ? 0 : start},${news} @@`,
      ...body,
    );
  }
  return `${lines.join('\n')}\n`;
}

/** A change no rule should mind. */
export const CLEAN = file('src/app.ts', [' const a = 1;', '-const b = 2;', '+const b = 3;']);
