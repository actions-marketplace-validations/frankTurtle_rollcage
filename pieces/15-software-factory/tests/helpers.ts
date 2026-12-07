import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide, start } from '../src/demo-runs.js';
import type { FactoryRecord } from '../src/factory.js';
import type { SCENARIOS } from '../src/scenarios.js';

export const PIECE = join(dirname(fileURLToPath(import.meta.url)), '..');
export function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

export const tmp = (): string => mkdtempSync(join(tmpdir(), 'factory-'));

export const runScenario = (id: keyof typeof SCENARIOS) => start(id);

export const resumeScenario = (
  id: keyof typeof SCENARIOS,
  record: FactoryRecord,
  approved: boolean,
  by = 'bear',
) => decide(id, record, approved, by);
