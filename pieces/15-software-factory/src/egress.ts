import type { FetchLike } from '@adl/shared';

/** Thrown when the run tries to reach a host outside `sandbox.egressAllow`. */
export class EgressBlocked extends Error {
  constructor(readonly host: string) {
    super(`egress to ${host} is blocked: it is not in sandbox.egressAllow`);
    this.name = 'EgressBlocked';
  }
}

/** True when `url` is https and its host is on the allowlist exactly (no subdomain matching). */
export function hostAllowed(url: string, allow: readonly string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === 'https:' && parsed.port === '' && allow.includes(parsed.hostname);
}

/**
 * fetch that refuses any host not on the allowlist. This is the in-process layer, for the agent's
 * own calls. The workflow adds the network layer (harden-runner with egress-policy block), which
 * also covers the programs the checks start.
 */
export function guardedFetch(allow: readonly string[], inner: FetchLike = fetch): FetchLike {
  return (url, init) =>
    hostAllowed(url, allow)
      ? inner(url, init)
      : Promise.reject(new EgressBlocked(URL.parse(url)?.host ?? url));
}
