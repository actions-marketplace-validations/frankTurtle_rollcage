import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALWAYS_PROTECTED,
  jsonSchema,
  loadConfig,
  protectedPaths,
  toBudget,
} from '../src/config.js';
import { PIECE } from './helpers.js';

const example = readFileSync(join(PIECE, 'examples/factory.yaml'), 'utf8');

describe('factory.yaml', () => {
  it('loads the example and fills defaults', () => {
    const c = loadConfig(example);
    expect(c.budgets.maxSteps).toBe(40);
    expect(c.verify.pieces).toEqual(['01', '04', '05', '06']);
    const minimal = loadConfig(
      'version: 1\nmodel: {provider: anthropic}\nbudgets: {}\nsandbox: {egressAllow: [api.anthropic.com]}\n',
    );
    expect(minimal.intake.label).toBe('factory:ready');
    expect(minimal.model.secret).toBe('ANTHROPIC_API_KEY');
    expect(minimal.receipt.sign).toBe('sigstore-keyless');
  });

  it('fails closed on missing, empty or invalid config', () => {
    expect(() => loadConfig(undefined)).toThrow(/missing/);
    expect(() => loadConfig('  ')).toThrow(/missing/);
    expect(() => loadConfig('version: 2')).toThrow(/invalid/);
    expect(() => loadConfig(example.replace('[api.anthropic.com', "['*.anthropic.com'"))).toThrow(
      /bare host/,
    );
    expect(() =>
      loadConfig(example.replace('[api.anthropic.com', '[https://api.anthropic.com')),
    ).toThrow(/bare host/);
    expect(() => loadConfig(`${example}\nextra: true\n`)).toThrow(/invalid/);
    expect(() => loadConfig(example.replace('maxSteps: 40', 'maxSteps: 100000'))).toThrow(
      /budgets.maxSteps/,
    );
  });

  it('accepts an OpenAI-compatible model only with a model id and an allowed https host', () => {
    const base = (model: string, allow = 'dashscope-intl.aliyuncs.com') =>
      `version: 1\nmodel: ${model}\nbudgets: {}\nsandbox: {egressAllow: [${allow}]}\n`;
    const url = 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1';
    const ok = loadConfig(base(`{provider: openai, model: qwen-plus, baseUrl: '${url}'}`));
    expect(ok.model).toMatchObject({ provider: 'openai', model: 'qwen-plus', baseUrl: url });
    expect(() => loadConfig(base(`{provider: openai, baseUrl: '${url}'}`))).toThrow(
      /provider openai needs model/,
    );
    expect(() =>
      loadConfig(base(`{provider: openai, model: m, baseUrl: '${url}'}`, 'api.openai.com')),
    ).toThrow(/must be in sandbox.egressAllow/);
    expect(() =>
      loadConfig(base("{provider: openai, model: m, baseUrl: 'http://localhost:11434/v1'}")),
    ).toThrow(/model.baseUrl/);
    expect(() =>
      loadConfig(base(`{provider: anthropic, baseUrl: '${url}'}`, 'api.anthropic.com')),
    ).toThrow(/baseUrl is for provider openai/);
  });

  it('always protects the factory controls, and config only adds to them', () => {
    const paths = protectedPaths(loadConfig(example));
    for (const p of ALWAYS_PROTECTED) expect(paths).toContain(p);
    expect(paths).toContain('package.json');
  });

  it('maps budgets to Escapement fields', () => {
    expect(toBudget(loadConfig(example))).toEqual({
      maxSteps: 40,
      maxToolCalls: 120,
      maxTotalTokens: 400000,
      maxWallClockMs: 20 * 60_000,
    });
  });

  it('keeps the committed JSON Schema in step with the code', () => {
    const committed = JSON.parse(readFileSync(join(PIECE, 'factory.schema.json'), 'utf8'));
    expect(committed).toEqual(jsonSchema());
  });
});
