import { describe, expect, it, vi } from 'vitest';
import { EgressBlocked, guardedFetch, hostAllowed } from '../src/egress.js';

describe('egress allowlist', () => {
  it('allows exact https hosts only', () => {
    const allow = ['api.anthropic.com'];
    expect(hostAllowed('https://api.anthropic.com/v1/messages', allow)).toBe(true);
    expect(hostAllowed('http://api.anthropic.com/', allow)).toBe(false);
    expect(hostAllowed('https://api.anthropic.com:8443/', allow)).toBe(false);
    expect(hostAllowed('https://evil.api.anthropic.com/', allow)).toBe(false);
    expect(hostAllowed('https://api.anthropic.com.evil.example/', allow)).toBe(false);
    expect(hostAllowed('not a url', allow)).toBe(false);
  });

  it('blocks a non-allowlisted domain before any request is made', async () => {
    const inner = vi.fn(async () => new Response('ok'));
    const f = guardedFetch(['api.anthropic.com'], inner);
    await expect(f('https://evil.example/x', {})).rejects.toBeInstanceOf(EgressBlocked);
    await expect(f('garbage', {})).rejects.toThrow(/garbage is blocked/);
    expect(inner).not.toHaveBeenCalled();
    await f('https://api.anthropic.com/v1/messages', {});
    expect(inner).toHaveBeenCalledOnce();
  });
});
