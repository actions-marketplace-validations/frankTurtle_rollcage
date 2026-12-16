import { AnthropicLlm, FakeLlm } from '@adl/shared';
import { describe, expect, it } from 'vitest';
import { runFactory } from '../src/factory.js';
import { guardedFetch } from '../src/egress.js';
import type { LlmClient } from '@adl/shared';
import { modelProvider } from '../src/provider.js';

const claudeProvider = (llm: LlmClient, options?: { model?: string; maxTokens?: number }) =>
  modelProvider(llm, 'claude', options);
import { DEMO_REPO, demoConfig, fixedDeps, markerChecks } from '../src/scenarios.js';
import { Workspace } from '../src/workspace.js';

const issue = { number: 9, title: 't', body: 'b' };
const run = (provider: ReturnType<typeof claudeProvider>) => {
  const workspace = Workspace.inMemory(DEMO_REPO);
  return runFactory({
    config: demoConfig(),
    issue,
    workspace,
    provider,
    runCheck: markerChecks(workspace),
    baseSha: 's',
    deps: fixedDeps(),
  });
};

describe('Claude adapter', () => {
  it('drives a run through the JSON turn protocol', async () => {
    const llm = new FakeLlm([
      JSON.stringify({
        say: 'fix',
        tool_calls: [{ name: 'write_file', args: { path: 'src/x.ts', content: 'x' } }],
      }),
      JSON.stringify({ say: 'done', tool_calls: [] }),
    ]);
    const record = await run(claudeProvider(llm, { model: 'claude-test', maxTokens: 100 }));
    expect(record.status).toBe('completed');
    expect(llm.calls[0]).toMatchObject({ model: 'claude-test', maxTokens: 100 });
  });

  it('fails the run closed when the client throws', async () => {
    const record = await run(claudeProvider(new FakeLlm([new Error('down')])));
    expect(record.status).toBe('halted');
    expect(record.reason).toMatch(/provider.llm_failed: down/);
  });

  it('retries a transient API failure and carries on', async () => {
    const llm = new FakeLlm([
      new Error('AnthropicLlm: API request failed with status 500'),
      new Error('AnthropicLlm: API request failed with status 529'),
      JSON.stringify({
        say: 'fix',
        tool_calls: [{ name: 'write_file', args: { path: 'src/x.ts', content: 'x' } }],
      }),
      JSON.stringify({ say: 'done', tool_calls: [] }),
    ]);
    const record = await run(claudeProvider(llm));
    expect(record.status).toBe('completed');
  });

  it('retries a dropped connection', async () => {
    const llm = new FakeLlm([
      new TypeError('fetch failed'),
      JSON.stringify({ say: 'nothing to do', tool_calls: [] }),
    ]);
    await run(claudeProvider(llm));
    expect(llm.calls).toHaveLength(2);
  });

  it('halts once a transient failure outlasts its attempts', async () => {
    const down = () => new Error('AnthropicLlm: API request failed with status 503');
    const record = await run(claudeProvider(new FakeLlm([down(), down(), down(), down()])));
    expect(record.status).toBe('halted');
    expect(record.reason).toMatch(/503/);
  });

  it('does not retry a rejected request', async () => {
    const llm = new FakeLlm([new Error('AnthropicLlm: API request failed with status 401')]);
    const record = await run(claudeProvider(llm));
    expect(record.reason).toMatch(/provider.llm_failed: .*401/);
    expect(llm.calls).toHaveLength(1);
  });

  it('halts a run whose model endpoint is not on the egress allowlist, with no request sent', async () => {
    let sent = 0;
    const fetchSpy = async () => {
      sent++;
      return new Response('{}');
    };
    const llm = new AnthropicLlm(
      { ANTHROPIC_API_KEY: 'test-key' },
      guardedFetch(['registry.npmjs.org'], fetchSpy),
    );
    const record = await run(claudeProvider(llm));
    expect(record.status).toBe('halted');
    expect(record.reason).toMatch(/egress to api.anthropic.com is blocked/);
    expect(sent).toBe(0);
    expect(record.ledger).not.toBeNull();
  });
});
