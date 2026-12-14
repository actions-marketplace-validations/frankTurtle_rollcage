import { describe, expect, it } from 'vitest';
import { system, user } from 'escapement';
import { FakeLlm, type LlmClient, type LlmResponse } from '../src/index.js';
import { isTransientLlmError, llmProvider } from '../src/escapement.js';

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
