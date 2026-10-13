import { describe, it, expect } from 'vitest';
import { amountOnFilter, summarizeAmountRange } from './TableFilters.js';

// HDD-TODO #237 follow-up — Amount's filterDropdown gained Category/Tags
// checklists (owner's own call: no dedicated column for them to filter
// from, so extend the one filter icon Amount already has). Covers the new
// JSON encoding (decodeAmountFilter is internal, exercised only through
// these two exported entry points) and the AND-across-dimensions /
// OR-within-a-checklist combination logic, not the UI itself.

interface Row { amount: string | null; category: string | null; tags: string[] }

const getAmount = (r: Row) => r.amount;
const getCategory = (r: Row) => r.category;
const getTags = (r: Row) => r.tags;

describe('amountOnFilter (amount + category + tags)', () => {
  const filterFn = amountOnFilter<Row>(getAmount, getCategory, getTags);

  it('matches on amount range alone when no category/tags are selected', () => {
    const key = JSON.stringify({ min: 10, max: 50, categories: [], tags: [] });
    expect(filterFn(key, { amount: '25', category: null, tags: [] })).toBe(true);
    expect(filterFn(key, { amount: '5', category: null, tags: [] })).toBe(false);
  });

  it('excludes a row with no category when categories are selected', () => {
    const key = JSON.stringify({ min: null, max: null, categories: ['Groceries'], tags: [] });
    expect(filterFn(key, { amount: '10', category: null, tags: [] })).toBe(false);
    expect(filterFn(key, { amount: '10', category: 'Groceries', tags: [] })).toBe(true);
    expect(filterFn(key, { amount: '10', category: 'Transport', tags: [] })).toBe(false);
  });

  it('ORs within the categories checklist — matches any selected category, not all', () => {
    const key = JSON.stringify({ min: null, max: null, categories: ['Groceries', 'Transport'], tags: [] });
    expect(filterFn(key, { amount: '10', category: 'Transport', tags: [] })).toBe(true);
  });

  it('matches a tag by intersection — any selected tag present is enough', () => {
    const key = JSON.stringify({ min: null, max: null, categories: [], tags: ['recurring', 'shared'] });
    expect(filterFn(key, { amount: '10', category: null, tags: ['recurring'] })).toBe(true);
    expect(filterFn(key, { amount: '10', category: null, tags: ['reimbursable'] })).toBe(false);
    expect(filterFn(key, { amount: '10', category: null, tags: [] })).toBe(false);
  });

  it('ANDs amount range, category, and tags together when all three are set', () => {
    const key = JSON.stringify({ min: 10, max: 50, categories: ['Groceries'], tags: ['recurring'] });
    expect(filterFn(key, { amount: '25', category: 'Groceries', tags: ['recurring'] })).toBe(true);
    // Right category/tag, amount out of range
    expect(filterFn(key, { amount: '5', category: 'Groceries', tags: ['recurring'] })).toBe(false);
    // Right amount/tag, wrong category
    expect(filterFn(key, { amount: '25', category: 'Transport', tags: ['recurring'] })).toBe(false);
  });

  it('falls back to no-op filtering (matches everything) on malformed JSON', () => {
    expect(filterFn('not json', { amount: '10', category: null, tags: [] })).toBe(true);
  });
});

describe('summarizeAmountRange', () => {
  it('summarizes an amount-only range', () => {
    expect(summarizeAmountRange(JSON.stringify({ min: 10, max: 50, categories: [], tags: [] }))).toBe('10–50');
    expect(summarizeAmountRange(JSON.stringify({ min: 10, max: null, categories: [], tags: [] }))).toBe('≥ 10');
    expect(summarizeAmountRange(JSON.stringify({ min: null, max: 50, categories: [], tags: [] }))).toBe('≤ 50');
  });

  it('appends category/tag counts with correct singular/plural wording', () => {
    expect(summarizeAmountRange(JSON.stringify({ min: null, max: null, categories: ['Groceries'], tags: [] })))
      .toBe('1 category');
    expect(summarizeAmountRange(JSON.stringify({ min: null, max: null, categories: ['A', 'B'], tags: [] })))
      .toBe('2 categories');
    expect(summarizeAmountRange(JSON.stringify({ min: null, max: null, categories: [], tags: ['recurring'] })))
      .toBe('1 tag');
    expect(summarizeAmountRange(JSON.stringify({ min: null, max: null, categories: [], tags: ['a', 'b'] })))
      .toBe('2 tags');
  });

  it('combines all three parts when set together', () => {
    const key = JSON.stringify({ min: 10, max: 50, categories: ['Groceries'], tags: ['recurring', 'shared'] });
    expect(summarizeAmountRange(key)).toBe('10–50, 1 category, 2 tags');
  });

  it('returns an empty string when nothing is set', () => {
    expect(summarizeAmountRange(JSON.stringify({ min: null, max: null, categories: [], tags: [] }))).toBe('');
  });
});
