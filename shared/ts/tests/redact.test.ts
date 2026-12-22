import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
describe('secretEncodings', () => {
  it('lists plain, hex and base64 at every byte alignment, so a longer encoded text is caught', async () => {
    const { secretEncodings } = await import('../src/redact.js');
    // Made at run time, so no credential-shaped string is committed.
    const secret = `k${randomBytes(18).toString('hex')}`;
    const forms = secretEncodings(secret);
    expect(forms.slice(0, 3)).toEqual([
      secret,
      Buffer.from(secret).toString('hex'),
      Buffer.from(secret).toString('hex').toUpperCase(),
    ]);
    for (const prefix of ['', 'a', 'ab', 'abc']) {
      const encoded = Buffer.from(`${prefix}${secret} and more`).toString('base64');
      expect(forms.some((f) => encoded.includes(f))).toBe(true);
    }
    expect(secretEncodings('short')).toHaveLength(3);
  });
});
