import { readFileSync } from 'node:fs';
import type { FetchLike } from '@adl/shared';
import { COMMENT_MARKER } from './comment.js';
import type { GateIO, PrContext, PrMeta } from './types.js';

const API_VERSION = '7.1';

/** Where a pull request lives in Azure Repos. Built from the predefined pipeline variables. */
export interface AzurePrRef {
  /** System.CollectionUri, for example https://dev.azure.com/org/ */
  collectionUri: string;
  /** System.TeamProject (name or id). */
  project: string;
  /** Build.Repository.ID */
  repositoryId: string;
  /** System.PullRequest.PullRequestId */
  pullRequestId: number;
}

interface Identity {
  uniqueName?: string;
  displayName?: string;
  isContainer?: boolean;
}

interface Thread {
  id: number;
  comments?: { id: number; content?: string }[];
}

/** Azure DevOps reviewer vote meaning "approved" (10) or "approved with suggestions" (5). */
const APPROVING_VOTES = new Set([10, 5]);

/**
 * Small Azure Repos REST client. It reads one pull request and creates or updates one comment
 * thread. Like the GitHub client it has no method to approve, complete or push.
 */
export class AzureDevOpsApi {
  private readonly base: string;

  constructor(
    private readonly token: string,
    private readonly ref: AzurePrRef,
    private readonly fetchImpl: FetchLike = fetch,
  ) {
    const collection = ref.collectionUri.endsWith('/')
      ? ref.collectionUri
      : `${ref.collectionUri}/`;
    this.base = `${collection}${encodeURIComponent(ref.project)}/_apis/git/repositories/${encodeURIComponent(ref.repositoryId)}/pullRequests/${ref.pullRequestId}`;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const url = `${this.base}${path}${path.includes('?') ? '&' : '?'}api-version=${API_VERSION}`;
    const res = await this.fetchImpl(url, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      throw new Error(`Azure DevOps ${method} ${path || '/'} failed: HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  }

  async getPull(): Promise<{ meta: PrMeta; approvals: string[] }> {
    const pr = await this.call<{
      pullRequestId: number;
      title: string;
      createdBy: Identity;
      labels?: { name: string; active?: boolean }[];
      reviewers?: (Identity & { vote?: number })[];
    }>('GET', '');
    const login = (i: Identity) => i.uniqueName ?? i.displayName ?? 'unknown';
    return {
      meta: {
        number: pr.pullRequestId,
        title: pr.title,
        author: login(pr.createdBy),
        labels: (pr.labels ?? []).filter((l) => l.active !== false).map((l) => l.name),
      },
      // Group reviewers (isContainer) vote on behalf of a team, not a person; skip them.
      approvals: (pr.reviewers ?? [])
        .filter((r) => !r.isContainer && APPROVING_VOTES.has(r.vote ?? 0))
        .map(login),
    };
  }

  /** Create the gate's thread, or update its first comment in place if it already exists. */
  async upsertComment(body: string): Promise<'created' | 'updated'> {
    const { value: threads } = await this.call<{ value: Thread[] }>('GET', '/threads');
    for (const thread of threads) {
      const first = thread.comments?.[0];
      if (first?.content?.includes(COMMENT_MARKER)) {
        await this.call('PATCH', `/threads/${thread.id}/comments/${first.id}`, { content: body });
        return 'updated';
      }
    }
    await this.call('POST', '/threads', {
      comments: [{ parentCommentId: 0, content: body, commentType: 1 }],
      status: 1,
    });
    return 'created';
  }
}

/**
 * Reads a pull request from Azure Repos. Azure DevOps has no unified-diff endpoint, so the diff
 * comes from a file the pipeline writes with `git diff` against the target branch.
 */
export class AzureDevOpsIO implements GateIO {
  constructor(
    private readonly api: AzureDevOpsApi,
    private readonly diffPath: string,
    private readonly dryRun: boolean,
    private readonly print: (text: string) => void,
  ) {}

  async load(): Promise<PrContext> {
    const { meta, approvals } = await this.api.getPull();
    return { meta, approvals, diff: readFileSync(this.diffPath, 'utf8') };
  }

  async publish(body: string): Promise<string> {
    if (this.dryRun) {
      this.print(body);
      return 'dry-run (printed, not posted)';
    }
    return this.api.upsertComment(body);
  }
}

/** Build the PR reference from the predefined Azure Pipelines environment variables. */
export function azureRefFromEnv(
  env: Record<string, string | undefined>,
  prFlag?: string,
): AzurePrRef {
  const collectionUri = env['SYSTEM_COLLECTIONURI'];
  const project = env['SYSTEM_TEAMPROJECT'];
  const repositoryId = env['BUILD_REPOSITORY_ID'];
  const pullRequestId = Number(prFlag ?? env['SYSTEM_PULLREQUEST_PULLREQUESTID']);
  if (!collectionUri || !project || !repositoryId) {
    throw new Error(
      'Azure DevOps mode needs SYSTEM_COLLECTIONURI, SYSTEM_TEAMPROJECT and BUILD_REPOSITORY_ID (run it inside Azure Pipelines)',
    );
  }
  if (!Number.isInteger(pullRequestId) || pullRequestId <= 0) {
    throw new Error('no PR number: pass --pr or run on an Azure Repos pull request build');
  }
  return { collectionUri, project, repositoryId, pullRequestId };
}
