import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AzureDevOpsApi, AzureDevOpsIO, azureRefFromEnv } from '../src/azure-devops.ts';
import { runCli } from '../src/cli.ts';
import { COMMENT_MARKER } from '../src/comment.ts';

const ref = {
  collectionUri: 'https://dev.azure.com/org/',
  project: 'My Project',
  repositoryId: 'repo-id',
  pullRequestId: 9,
};
const BASE = '/org/My%20Project/_apis/git/repositories/repo-id/pullRequests/9';

interface Call {
  method: string;
  path: string;
  query: string;
  auth: string | null;
  body?: unknown;
}

/** Fake Azure DevOps: routes by method and path, records every call. */
function fakeAzure(routes: Record<string, (call: Call) => unknown>) {
  const calls: Call[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const call: Call = {
      method: init.method ?? 'GET',
      path: u.pathname.replace(BASE, '') || '/',
      query: u.search,
      auth: new Headers(init.headers).get('authorization'),
      ...(init.body ? { body: JSON.parse(String(init.body)) } : {}),
    };
    calls.push(call);
    const route = routes[`${call.method} ${call.path}`];
    if (!route) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify(route(call) ?? {}));
  };
  return { fetchImpl, calls };
}

const pr = {
  pullRequestId: 9,
  title: 'Add login',
  createdBy: { uniqueName: 'dev@example.com' },
  labels: [
    { name: 'auth', active: true },
    { name: 'old', active: false },
  ],
  reviewers: [
    { uniqueName: 'lead@example.com', vote: 10 },
    { uniqueName: 'peer@example.com', vote: 5 },
    { uniqueName: 'waiting@example.com', vote: -5 },
    { uniqueName: '[proj]\\Team', vote: 10, isContainer: true },
  ],
};

describe('AzureDevOpsApi', () => {
  it('maps the pull request, its active labels and its human approvals', async () => {
    const { fetchImpl, calls } = fakeAzure({ 'GET /': () => pr });
    const api = new AzureDevOpsApi('tok-not-real', ref, fetchImpl);
    expect(await api.getPull()).toEqual({
      meta: { number: 9, title: 'Add login', author: 'dev@example.com', labels: ['auth'] },
      approvals: ['lead@example.com', 'peer@example.com'],
    });
    expect(calls[0]?.auth).toBe('Bearer tok-not-real');
    expect(calls[0]?.query).toBe('?api-version=7.1');
  });

  it('creates one thread when none carries the marker', async () => {
    const { fetchImpl, calls } = fakeAzure({
      'GET /threads': () => ({ value: [{ id: 1, comments: [{ id: 1, content: 'hello' }] }] }),
      'POST /threads': () => ({ id: 2 }),
    });
    const api = new AzureDevOpsApi('t', ref, fetchImpl);
    expect(await api.upsertComment(`${COMMENT_MARKER}\nbody`)).toBe('created');
    expect(calls.at(-1)?.body).toEqual({
      comments: [{ parentCommentId: 0, content: `${COMMENT_MARKER}\nbody`, commentType: 1 }],
      status: 1,
    });
  });

  it('updates the existing thread in place instead of adding another', async () => {
    const { fetchImpl, calls } = fakeAzure({
      'GET /threads': () => ({
        value: [
          { id: 3, comments: [{ id: 1, content: 'unrelated' }] },
          { id: 4, comments: [{ id: 7, content: `${COMMENT_MARKER} old` }] },
        ],
      }),
      'PATCH /threads/4/comments/7': () => ({}),
    });
    const api = new AzureDevOpsApi('t', ref, fetchImpl);
    expect(await api.upsertComment('new')).toBe('updated');
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    expect(calls.at(-1)?.body).toEqual({ content: 'new' });
  });

  it('surfaces HTTP failures with the status', async () => {
    const { fetchImpl } = fakeAzure({});
    await expect(new AzureDevOpsApi('t', ref, fetchImpl).getPull()).rejects.toThrow('HTTP 404');
  });
});

describe('AzureDevOpsIO', () => {
  it('reads the diff from the file the pipeline wrote and prints on dry run', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rg-az-'));
    const diff = join(dir, 'pr.diff');
    writeFileSync(diff, 'diff --git a/x b/x\n');
    const { fetchImpl, calls } = fakeAzure({ 'GET /': () => pr });
    const printed: string[] = [];
    const io = new AzureDevOpsIO(new AzureDevOpsApi('t', ref, fetchImpl), diff, true, (t) =>
      printed.push(t),
    );
    expect((await io.load()).diff).toBe('diff --git a/x b/x\n');
    expect(await io.publish('body')).toMatch(/dry-run/);
    expect(printed).toEqual(['body']);
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });
});

describe('azureRefFromEnv', () => {
  const env = {
    SYSTEM_COLLECTIONURI: 'https://dev.azure.com/org/',
    SYSTEM_TEAMPROJECT: 'p',
    BUILD_REPOSITORY_ID: 'r',
    SYSTEM_PULLREQUEST_PULLREQUESTID: '12',
  };

  it('reads the predefined pipeline variables', () => {
    expect(azureRefFromEnv(env)).toEqual({
      collectionUri: 'https://dev.azure.com/org/',
      project: 'p',
      repositoryId: 'r',
      pullRequestId: 12,
    });
  });

  it('fails outside a pull request build', () => {
    expect(() => azureRefFromEnv({ ...env, SYSTEM_PULLREQUEST_PULLREQUESTID: '' })).toThrow(
      /no PR number/,
    );
    expect(() => azureRefFromEnv({})).toThrow(/SYSTEM_COLLECTIONURI/);
  });
});

describe('risk-gate evaluate --platform azure-devops', () => {
  it('needs the job access token and a diff file', async () => {
    const err: string[] = [];
    const deps = { env: {}, out: () => undefined, err: (t: string) => err.push(t) };
    expect(await runCli(['evaluate', '--platform', 'azure-devops'], deps)).toBe(2);
    expect(err.join()).toMatch(/SYSTEM_ACCESSTOKEN/);
    expect(await runCli(['evaluate', '--platform', 'gitlab'], deps)).toBe(2);
    expect(err.join()).toMatch(/--platform must be/);
  });
});
