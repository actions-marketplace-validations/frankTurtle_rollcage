import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { refused } from '../src/factory.js';
import { keyEncodings, loadModelKey, recordLeaks } from '../src/secrets.js';
import { tmp } from './helpers.js';

const KEY = 'sk-ant-api03-canary0123456789abcdefghijklmnopqrstuvwxyz';
const withChanges = (changes: Record<string, string>) => ({
  ...refused(7, 'abc', 'x'),
  changes,
});

describe('model key handling', () => {
  it('reads the key from <NAME>_FILE and deletes the file, or from <NAME> for local runs', () => {
    const file = join(tmp(), 'key');
    writeFileSync(file, `${KEY}\n`, { mode: 0o600 });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(loadModelKey({ ANTHROPIC_API_KEY_FILE: file }, 'ANTHROPIC_API_KEY')).toBe(KEY);
    expect(existsSync(file)).toBe(false);
    expect(loadModelKey({ MY_KEY: 'direct' }, 'MY_KEY')).toBe('direct');
    expect(loadModelKey({}, 'ANTHROPIC_API_KEY')).toBeUndefined();
    expect(() => loadModelKey({ K_FILE: join(tmp(), 'missing') }, 'K')).toThrow(/ENOENT/);
  });

  it('finds the key in a record plain, as hex, and as base64 or base64url at any alignment', () => {
    for (const prefix of ['', 'a', 'ab', 'abc']) {
      const blob = Buffer.from(`${prefix}export KEY=${KEY}\n`);
      for (const encoded of [
        blob.toString('base64'),
        blob.toString('base64url'),
        blob.toString('hex'),
        blob.toString('hex').toUpperCase(),
      ]) {
        const record = withChanges({ 'out.txt': `data: ${encoded}` });
        expect(recordLeaks(record, KEY)).toEqual(['the record contains the model key']);
      }
    }
    // In the ledger (check output), not only in the changed files.
    const inLedger = { ...withChanges({}), reason: `checks said ${KEY}` };
    expect(recordLeaks(inLedger, KEY)).toEqual(['the record contains the model key']);
    expect(recordLeaks(withChanges({ 'a.ts': 'fine' }), KEY)).toEqual([]);
    expect(keyEncodings('short')).toEqual(['short', '73686f7274', '73686F7274']);
  });

  it('flags credential-shaped strings in changed files, naming the kind and file, never the value', () => {
    const token = `ghp_${'A1b2C3d4'.repeat(5)}`;
    const problems = recordLeaks(
      withChanges({
        'src/a.ts': `const t = '${token}';`,
        'keys/id': '-----BEGIN OPENSSH PRIVATE KEY-----\n...',
        'ok.ts': 'const sk = "sk-test";',
      }),
      undefined,
    );
    expect(problems).toEqual([
      'src/a.ts contains something shaped like a GitHub token',
      'keys/id contains something shaped like a private key',
    ]);
    expect(problems.join()).not.toContain(token);
  });
});
