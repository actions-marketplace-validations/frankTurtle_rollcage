import { describe, expect, it } from 'vitest';
import {
  AnthropicLlm,
  OpenAiCompatibleLlm,
  createLlm,
  hasLlmCredentials,
  resolveLlmSettings,
  selectLlm,
  type FetchLike,
} from '../src/index.js';
import { envModelProvider, normalizeSay } from '../src/escapement.js';
import { completeStructured } from '../src/structured.js';
import { z } from 'zod';

interface Call {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function fakeFetch(reply: unknown, status = 200): { fetchImpl: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
    });
    return new Response(JSON.stringify(reply), { status });
  };
  return { fetchImpl, calls };
}

const ok = (content: unknown, finish = 'stop') => ({
  choices: [{ message: { content }, finish_reason: finish }],
  usage: { prompt_tokens: 12, completion_tokens: 3 },
});

const OPENAI = { ROLLCAGE_LLM_PROVIDER: 'openai', ROLLCAGE_LLM_MODEL: 'gpt-test' };

describe('resolveLlmSettings', () => {
  it('defaults to Anthropic with the existing names', () => {
    expect(resolveLlmSettings({})).toMatchObject({
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      apiKey: undefined,
    });
    expect(
      resolveLlmSettings({ ANTHROPIC_API_KEY: 'a', ANTHROPIC_MODEL: 'claude-x' }),
    ).toMatchObject({ provider: 'anthropic', apiKey: 'a', model: 'claude-x' });
  });

  it('prefers the ROLLCAGE_LLM_* names', () => {
    expect(
      resolveLlmSettings({
        ROLLCAGE_LLM_API_KEY: 'r',
        ANTHROPIC_API_KEY: 'a',
        ROLLCAGE_LLM_MODEL: 'm',
        ANTHROPIC_MODEL: 'x',
      }),
    ).toMatchObject({ apiKey: 'r', model: 'm' });
  });

  it('reads OpenAI-compatible settings, trimming the base URL', () => {
    expect(resolveLlmSettings({ ROLLCAGE_LLM_PROVIDER: 'OpenAI' })).toEqual({
      provider: 'openai',
      model: undefined,
      apiKey: undefined,
      baseUrl: 'https://api.openai.com/v1',
      jsonMode: 'object',
    });
    expect(
      resolveLlmSettings({
        ROLLCAGE_LLM_PROVIDER: 'openai',
        OPENAI_API_KEY: 'o',
        OPENAI_MODEL: 'qwen-plus',
        OPENAI_BASE_URL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/',
      }),
    ).toEqual({
      provider: 'openai',
      model: 'qwen-plus',
      apiKey: 'o',
      baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      jsonMode: 'object',
    });
  });

  it('rejects an unknown provider', () => {
    expect(() => resolveLlmSettings({ ROLLCAGE_LLM_PROVIDER: 'gemini' })).toThrow(
      'ROLLCAGE_LLM_PROVIDER must be anthropic or openai',
    );
  });

  it('knows when live calls are configured', () => {
    expect(hasLlmCredentials({})).toBe(false);
    expect(hasLlmCredentials({ ANTHROPIC_API_KEY: 'a' })).toBe(true);
    expect(hasLlmCredentials({ ROLLCAGE_LLM_PROVIDER: 'openai' })).toBe(false);
    expect(hasLlmCredentials({ ...OPENAI, OPENAI_API_KEY: 'o' })).toBe(true);
    // A local server (Ollama, vLLM) needs no key.
    expect(
      hasLlmCredentials({ ...OPENAI, ROLLCAGE_LLM_BASE_URL: 'http://localhost:11434/v1' }),
    ).toBe(true);
  });
});

describe('OpenAiCompatibleLlm', () => {
  it('needs a model id', () => {
    expect(() => new OpenAiCompatibleLlm({})).toThrow('ROLLCAGE_LLM_MODEL');
  });

  it('calls OpenAI with max_completion_tokens and reasoning_effort', async () => {
    const { fetchImpl, calls } = fakeFetch(ok('hello'));
    const llm = new OpenAiCompatibleLlm({ ...OPENAI, ROLLCAGE_LLM_API_KEY: 'sk' }, fetchImpl);
    const res = await llm.complete({ system: 'sys', prompt: 'hi', maxTokens: 50, effort: 'max' });
    expect(res).toEqual({
      text: 'hello',
      model: 'gpt-test',
      stopReason: 'stop',
      usage: { inputTokens: 12, outputTokens: 3 },
    });
    expect(calls[0]?.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(calls[0]?.headers['authorization']).toBe('Bearer sk');
    expect(calls[0]?.body).toEqual({
      model: 'gpt-test',
      max_completion_tokens: 50,
      reasoning_effort: 'high',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hi' },
      ],
    });
  });

  it('sends only portable fields to a compatible server, with no key when none is set', async () => {
    const { fetchImpl, calls } = fakeFetch({ choices: [{ message: { content: 'x' } }] });
    const llm = new OpenAiCompatibleLlm(
      { ...OPENAI, ROLLCAGE_LLM_BASE_URL: 'http://localhost:11434/v1' },
      fetchImpl,
    );
    const res = await llm.complete({ prompt: 'hi', effort: 'low', model: 'qwen3' });
    expect(res).toEqual({ text: 'x', model: 'qwen3' });
    expect(calls[0]?.url).toBe('http://localhost:11434/v1/chat/completions');
    expect(calls[0]?.headers['authorization']).toBeUndefined();
    expect(calls[0]?.body).toEqual({
      model: 'qwen3',
      max_tokens: 1024,
      messages: [{ role: 'user', content: 'hi' }],
    });
  });

  it('asks for JSON mode when the caller parses JSON', async () => {
    const { fetchImpl, calls } = fakeFetch(ok('{"items":[{"d":"x"}]}'));
    const llm = new OpenAiCompatibleLlm(OPENAI, fetchImpl);
    const schema = z.object({ items: z.array(z.object({ d: z.string() })) });
    const result = await completeStructured(llm, { prompt: 'p' }, schema, () => ({ items: [] }));
    expect(result.source).toBe('model');
    expect(calls[0]?.body['response_format']).toEqual({ type: 'json_object' });
    await llm.complete({ prompt: 'plain' });
    expect(calls[1]?.body).not.toHaveProperty('response_format');
  });

  it('sends the reply schema in schema mode, and nothing when JSON mode is off', async () => {
    const schema = z.object({ d: z.string() });
    const run = async (mode: string) => {
      const { fetchImpl, calls } = fakeFetch(ok('{"d":"x"}'));
      const llm = new OpenAiCompatibleLlm({ ...OPENAI, ROLLCAGE_LLM_JSON_MODE: mode }, fetchImpl);
      await completeStructured(llm, { prompt: 'p' }, schema, () => ({ d: '' }));
      await llm.complete({ prompt: 'p', json: true });
      return calls.map((c) => c.body['response_format'] as Record<string, unknown> | undefined);
    };
    const [structured, bare] = await run('schema');
    expect(structured).toMatchObject({
      type: 'json_schema',
      json_schema: { name: 'reply', strict: false, schema: { type: 'object' } },
    });
    expect(bare).toEqual({ type: 'json_object' });
    expect(await run('off')).toEqual([undefined, undefined]);
    expect(() => resolveLlmSettings({ ...OPENAI, ROLLCAGE_LLM_JSON_MODE: 'strict' })).toThrow(
      'ROLLCAGE_LLM_JSON_MODE must be object, schema or off',
    );
  });

  it('names where a reply broke the schema', async () => {
    const { fetchImpl } = fakeFetch(ok('{"items":["a string"]}'));
    const schema = z.object({ items: z.array(z.object({ d: z.string() })) });
    const result = await completeStructured(
      new OpenAiCompatibleLlm(OPENAI, fetchImpl),
      { prompt: 'p' },
      schema,
      () => ({ items: [] }),
    );
    expect(result.reason).toMatch(/^schema validation failed: items\.0: /);
  });

  it('treats an unparsable base URL as a compatible server', async () => {
    const { fetchImpl, calls } = fakeFetch(ok('x'));
    await new OpenAiCompatibleLlm(
      { ...OPENAI, ROLLCAGE_LLM_BASE_URL: 'not a url' },
      fetchImpl,
    ).complete({ prompt: 'p' });
    expect(calls[0]?.body).toHaveProperty('max_tokens');
  });

  it('reports a cut-off reply as max_tokens', async () => {
    const { fetchImpl } = fakeFetch(ok('partial', 'length'));
    const llm = new OpenAiCompatibleLlm(OPENAI, fetchImpl);
    expect((await llm.complete({ prompt: 'p' })).stopReason).toBe('max_tokens');
    const empty = new OpenAiCompatibleLlm(OPENAI, fakeFetch(ok(null, 'length')).fetchImpl);
    await expect(empty.complete({ prompt: 'p' })).rejects.toThrow('cut off at the token limit');
  });

  it('reports the status only on failure, never the body', async () => {
    const { fetchImpl } = fakeFetch({ error: { message: 'secret detail' } }, 429);
    const llm = new OpenAiCompatibleLlm(OPENAI, fetchImpl);
    const error = await llm.complete({ prompt: 'p' }).catch((e: Error) => e);
    expect(String(error)).toContain('status 429');
    expect(String(error)).not.toContain('secret detail');
  });

  it('returns empty text for an empty reply', async () => {
    const llm = new OpenAiCompatibleLlm(OPENAI, fakeFetch({}).fetchImpl);
    expect((await llm.complete({ prompt: 'p' })).text).toBe('');
  });
});

describe('createLlm and selectLlm', () => {
  it('builds the configured client', () => {
    expect(createLlm({ ANTHROPIC_API_KEY: 'a' })).toBeInstanceOf(AnthropicLlm);
    expect(createLlm({ ROLLCAGE_LLM_API_KEY: 'r' })).toBeInstanceOf(AnthropicLlm);
    expect(createLlm(OPENAI)).toBeInstanceOf(OpenAiCompatibleLlm);
    expect(() => createLlm({})).toThrow('ANTHROPIC_API_KEY');
  });

  it('passes ROLLCAGE_LLM_* aliases to the Anthropic client', async () => {
    const { fetchImpl, calls } = fakeFetch({ content: [{ type: 'text', text: 'ok' }] });
    const res = await createLlm(
      { ROLLCAGE_LLM_API_KEY: 'r', ROLLCAGE_LLM_MODEL: 'claude-alias' },
      fetchImpl,
    ).complete({ prompt: 'p' });
    expect(res.model).toBe('claude-alias');
    expect(calls[0]?.headers['x-api-key']).toBe('r');
  });

  it('auto mode goes live for an OpenAI-compatible setup', async () => {
    expect(selectLlm('auto', { ...OPENAI, OPENAI_API_KEY: 'o' })).toBeInstanceOf(
      OpenAiCompatibleLlm,
    );
    await expect(selectLlm('auto', OPENAI).complete({ prompt: 'p' })).rejects.toThrow(
      'ROLLCAGE_LLM_API_KEY (or a local ROLLCAGE_LLM_BASE_URL) is not set',
    );
  });
});

describe('envModelProvider', () => {
  it('runs an OpenAI-compatible model through the JSON turn protocol', async () => {
    const { fetchImpl, calls } = fakeFetch(ok('{"say":"done","tool_calls":[]}'));
    const provider = envModelProvider({ name: 'openai', maxTokens: 100, env: OPENAI, fetchImpl });
    expect(provider.name).toBe('openai');
    const result = await provider.generate(
      { messages: [{ role: 'user', content: 'go' }], tools: [] },
      {} as never,
    );
    expect(result.ok).toBe(true);
    expect(calls[0]?.url).toContain('/chat/completions');
  });

  it('runs Anthropic with native tool calls, honouring the aliases', async () => {
    const { fetchImpl, calls } = fakeFetch({
      content: [{ type: 'text', text: 'hi' }],
      stop_reason: 'end_turn',
    });
    const provider = envModelProvider({
      name: 'anthropic',
      maxTokens: 100,
      env: { ROLLCAGE_LLM_API_KEY: 'r', ROLLCAGE_LLM_MODEL: 'claude-alias' },
      fetchImpl,
    });
    const result = await provider.generate(
      { messages: [{ role: 'user', content: 'go' }], tools: [] },
      {} as never,
    );
    expect(result.ok).toBe(true);
    expect(calls[0]?.body['model']).toBe('claude-alias');
    expect(calls[0]?.headers['x-api-key']).toBe('r');
  });
});

describe('normalizeSay', () => {
  it('turns an object say into its JSON text, and leaves everything else alone', () => {
    expect(JSON.parse(normalizeSay('{"say":{"verdict":"approve"},"tool_calls":[]}'))).toEqual({
      say: '{"verdict":"approve"}',
      tool_calls: [],
    });
    for (const text of [
      '{"say":"hi","tool_calls":[]}',
      'not json',
      '[1]',
      '{"say":null}',
      '{"tool_calls":[]}',
      '7',
    ]) {
      expect(normalizeSay(text)).toBe(text);
    }
  });

  it('gives a tool-calling turn with no say an empty say', () => {
    for (const text of [
      '{"tool_calls":[{"name":"run_tests","args":{}}]}',
      '{"say":null,"tool_calls":[{"name":"run_tests","args":{}}]}',
    ]) {
      expect(JSON.parse(normalizeSay(text))).toEqual({
        say: '',
        tool_calls: [{ name: 'run_tests', args: {} }],
      });
    }
  });

  it('wraps a bare final answer as a final turn', () => {
    const verdict = { verdict: 'approve', findings: [], assumptions: ['tests cover it'] };
    expect(JSON.parse(normalizeSay(JSON.stringify(verdict)))).toEqual({
      say: JSON.stringify(verdict),
      tool_calls: [],
    });
  });
});
