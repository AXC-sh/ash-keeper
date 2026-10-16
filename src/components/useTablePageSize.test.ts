import { describe, it, expect, beforeEach } from 'vitest';
import { readTablePageSize } from './useTablePageSize.js';

const store: Record<string, string> = {};
beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  (globalThis as any).localStorage = { getItem: (k: string) => store[k] ?? null };
});

describe('readTablePageSize', () => {
  it('falls back when missing or invalid', () => {
    expect(readTablePageSize()).toBe(20);
    store['ak.tablePageSize'] = '37';
    expect(readTablePageSize()).toBe(20);
    store['ak.tablePageSize'] = 'abc';
    expect(readTablePageSize()).toBe(20);
  });
  it('returns a stored valid option', () => {
    store['ak.tablePageSize'] = '100';
    expect(readTablePageSize()).toBe(100);
  });
  it('falls back when storage throws', () => {
    (globalThis as any).localStorage = { getItem: () => { throw new Error('x'); } };
    expect(readTablePageSize()).toBe(20);
  });
});
