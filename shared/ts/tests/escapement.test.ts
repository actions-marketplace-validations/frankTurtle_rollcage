import { describe, expect, it } from 'vitest';
import {
  assistant,
  createRegistry,
  defineTool,
  manualClock,
  ok,
  run,
  seededRng,
  sequentialIds,
  system,
  toolResult,
  user,
} from 'escapement';
import { FakeLlm, type FetchLike, type LlmClient, type LlmResponse } from '../src/index.js';
import { anthropicProvider, isTransientLlmError, llmProvider } from '../src/escapement.js';

const ctx = { runId: 'r', stepId: 's', attempt: 1 };
const req = { messages: [system('s'), user('goal')], tools: [] };
const valid = JSON.stringify({ say: 'ok', tool_calls: [] });
const opts = { name: 'test', maxTokens: 2048 };

/** A client that answers with this response. */
const answering = (response: Omit<LlmResponse, 'model'>): LlmClient => ({
  complete: async () => ({ model: 'm', ...response }),
});

describe('llmProvider', () => {
  it("sends the run's reply ceiling as maxTokens, and its own default otherwise", async () => {
    const a = new FakeLlm([valid]);
    await llmProvider(a, opts).generate({ ...req, maxOutputTokens: 6000 }, ctx);
    expect(a.calls[0]?.maxTokens).toBe(6000);
    const b = new FakeLlm([valid]);
    await llmProvider(b, { ...opts, model: 'm-1' }).generate(req, ctx);
    expect(b.calls[0]).toMatchObject({ maxTokens: 2048, model: 'm-1' });
  });

  it('turns a reply cut off at the ceiling into a repair turn that says so', async () => {
    const cut = '{"say": "writing", "tool_calls": [{"name": "write_file", "args": {"pa';
    const res = await llmProvider(
      answering({ text: cut, stopReason: 'max_tokens' }),
      opts,
    ).generate({ ...req, maxOutputTokens: 512 }, ctx);
    expect(!res.ok && res.error).toMatchObject({
      class: 'correctable',
      code: 'model.truncated',
    });
    expect(!res.ok && res.error.message).toContain('512-token output limit');
  });

  it('passes on the token usage the API reports', async () => {
    const res = await llmProvider(
      answering({
        text: valid,
        stopReason: 'end_turn',
        usage: { inputTokens: 900, outputTokens: 40 },
      }),
      opts,
    ).generate(req, ctx);
    expect(res.ok && res.value.usage).toEqual({ promptTokens: 900, completionTokens: 40 });
  });

  it('marks rate limits and outages transient, and anything else fatal', async () => {
    const fail = async (error: Error) => {
      const res = await llmProvider(new FakeLlm([error]), opts).generate(req, ctx);
      return !res.ok && res.error.class;
    };
    expect(await fail(new Error('AnthropicLlm: API request failed with status 529'))).toBe(
      'transient',
    );
    expect(await fail(new Error('AnthropicLlm: API request failed with status 400'))).toBe('fatal');
  });
});

describe('isTransientLlmError', () => {
  it('retries rate limits, server errors and dropped connections only', () => {
    const status = (n: number) => new Error(`AnthropicLlm: API request failed with status ${n}`);
    expect([408, 429, 500, 529].every((n) => isTransientLlmError(status(n)))).toBe(true);
    expect(isTransientLlmError(new TypeError('fetch failed'))).toBe(true);
    expect([400, 401, 403].some((n) => isTransientLlmError(status(n)))).toBe(false);
    expect(isTransientLlmError('status 429')).toBe(false);
  });
});

describe('anthropicProvider', () => {
  const env = { ANTHROPIC_API_KEY: 'test-key-not-real', ANTHROPIC_MODEL: 'm-1' };
  const readFile = {
    name: 'read_file',
    description: 'Read a file',
    schema: {
      type: 'object' as const,
      properties: { path: { type: 'string' as const } },
      required: ['path'],
    },
    readOnly: true,
    handler: async () => ok(''),
  };
  const tools = [readFile];

  /** A fetch that records the request body and answers with `reply`. */
  const api = (reply: unknown, init: ResponseInit = {}) => {
    const sent: Record<string, unknown>[] = [];
    const fetchImpl = async (_url: string, req: RequestInit) => {
      sent.push(JSON.parse(String(req.body)) as Record<string, unknown>);
      return new Response(JSON.stringify(reply), init);
    };
    return { sent, fetchImpl };
  };
  const make = (fetchImpl: FetchLike) =>
    anthropicProvider({ name: 'anthropic', maxTokens: 8192, env, fetchImpl });

  it('needs an API key', () => {
    expect(() => anthropicProvider({ name: 'a', maxTokens: 1, env: {} })).toThrow(
      'ANTHROPIC_API_KEY',
    );
  });

  it('sends tools natively and maps the transcript, joining tool results into one user turn', async () => {
    const { sent, fetchImpl } = api({
      content: [{ type: 'text', text: 'done' }],
      stop_reason: 'end_turn',
    });
    await make(fetchImpl).generate(
      {
        messages: [
          system('be brief'),
          user('goal'),
          assistant('reading', [
            { id: 'toolu_1', name: 'read_file', args: { path: 'a' } },
            { id: 'toolu_2', name: 'read_file', args: { path: 'b' } },
          ]),
          toolResult({ id: 'toolu_1', name: 'read_file' }, 'A'),
          toolResult({ id: 'toolu_2', name: 'read_file' }, '', true),
        ],
        tools,
        maxOutputTokens: 4000,
      },
      ctx,
    );
    expect(sent[0]).toMatchObject({
      model: 'm-1',
      max_tokens: 4000,
      system: 'be brief',
      tools: [{ name: 'read_file', description: 'Read a file', input_schema: readFile.schema }],
    });
    expect(sent[0]?.['messages']).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'goal' }] },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'reading' },
          { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a' } },
          { type: 'tool_use', id: 'toolu_2', name: 'read_file', input: { path: 'b' } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: 'A', is_error: false },
          { type: 'tool_result', tool_use_id: 'toolu_2', content: '(no output)', is_error: true },
        ],
      },
    ]);
  });

  it('turns tool_use blocks into tool calls, with usage, and keeps thinking blocks for the next turn', async () => {
    const content = [
      { type: 'thinking', thinking: 'hmm', signature: 'sig' },
      { type: 'text', text: 'let me look' },
      { type: 'tool_use', id: 'toolu_9', name: 'read_file', input: { path: 'x' } },
    ];
    const { sent, fetchImpl } = api({
      content,
      stop_reason: 'tool_use',
      usage: { input_tokens: 50, output_tokens: 7 },
    });
    const provider = make(fetchImpl);
    const res = await provider.generate({ messages: [user('goal')], tools }, ctx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value).toMatchObject({
      stopReason: 'tool_use',
      usage: { promptTokens: 50, completionTokens: 7 },
      message: {
        content: 'let me look',
        toolCalls: [{ id: 'toolu_9', name: 'read_file', args: { path: 'x' } }],
        providerData: content,
      },
    });
    await provider.generate({ messages: [user('goal'), res.value.message], tools }, ctx);
    expect((sent[1]?.['messages'] as { content: unknown }[])[1]?.content).toEqual(content);
  });

  it('reports a cut-off reply as max_tokens, for Escapement to repair', async () => {
    const { fetchImpl } = api({
      content: [{ type: 'text', text: 'part' }],
      stop_reason: 'max_tokens',
    });
    const res = await make(fetchImpl).generate({ messages: [user('goal')], tools: [] }, ctx);
    expect(res.ok && res.value.stopReason).toBe('max_tokens');
  });

  it('retries rate limits with the retry-after floor, and fails closed on anything else', async () => {
    const limited = await make(
      api({}, { status: 429, headers: { 'retry-after': '3' } }).fetchImpl,
    ).generate({ messages: [user('g')], tools: [] }, ctx);
    expect(!limited.ok && limited.error).toMatchObject({
      class: 'transient',
      detail: { status: 429, retryAfterMs: 3000 },
    });
    const bad = await make(api('secret-detail', { status: 400 }).fetchImpl).generate(
      { messages: [user('g')], tools: [] },
      ctx,
    );
    expect(!bad.ok && bad.error).toMatchObject({ class: 'fatal', code: 'provider.llm_failed' });
    expect(!bad.ok && bad.error.message).not.toContain('secret');
    const dropped = await make(async () => {
      throw new TypeError('fetch failed');
    }).generate({ messages: [user('g')], tools: [] }, ctx);
    expect(!dropped.ok && dropped.error.class).toBe('transient');
  });

  it('drives a whole Escapement run with native tool calls', async () => {
    const replies = [
      {
        content: [{ type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a' } }],
        stop_reason: 'tool_use',
      },
      { content: [{ type: 'text', text: 'it says A' }], stop_reason: 'end_turn' },
    ];
    const fetchImpl = async () => new Response(JSON.stringify(replies.shift()));
    const result = await run({
      goal: 'read a',
      provider: make(fetchImpl),
      tools: createRegistry([
        defineTool({
          name: 'read_file',
          description: 'Read a file',
          schema: readFile.schema,
          readOnly: true,
          handler: async () => ok('A'),
        }),
      ]),
      deps: { clock: manualClock(0), rng: seededRng('s'), ids: sequentialIds() },
    });
    expect(result.outcome).toMatchObject({ status: 'completed', output: 'it says A' });
  });
});
