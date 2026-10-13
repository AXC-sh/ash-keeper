import { describe, it, expect } from 'vitest';
import { checkSplit, checkDraftSplit, splitsPayload, draftSplitsFromJson, addPart, halfOfTotal, seedSplit } from './split-amounts';

// Money math itself is covered by src/lib/splits.test.ts; these pin the
// UI-only layer: trimming, user-facing reasons, draft <-> wire mapping.
describe('checkSplit reasons', () => {
  it('trims inputs before computing', () => {
    expect(checkSplit(' 20.000 ', [' 3.500 '])).toEqual({ ok: true, rest: '16.500', error: null });
  });
  it('invalid total', () => {
    expect(checkSplit('', ['1']).error).toBe('Enter a valid total amount first.');
  });
  it('empty, zero, negative, non-numeric parts', () => {
    for (const bad of ['', '0', '0.000', '-1', 'abc', '1,5']) {
      expect(checkSplit('20', [bad]).error).toBe('Every part except the last needs a positive amount.');
    }
  });
  it('sum reaching the total', () => {
    expect(checkSplit('20.000', ['20.000']).error)
      .toBe('The parts add up to the total or more; the last part must stay above zero.');
  });
});

describe('draft <-> wire', () => {
  const parts = [
    { amount: ' 3.500 ', note: ' sweets ', category: 'Sweets', tags: ['a'], journalId: '41' },
    { amount: '', note: '', category: ' ', tags: [] },
  ];
  it('checkDraftSplit ignores the last part\'s amount', () => {
    expect(checkDraftSplit('20.000', parts).rest).toBe('16.500');
  });
  it('payload nulls the last amount, trims, round-trips journalId, omits it on new parts', () => {
    expect(splitsPayload(parts)).toEqual([
      { amount: '3.500', note: 'sweets', category: 'Sweets', tags: ['a'], journalId: '41' },
      { amount: null, note: '', category: null, tags: [] },
    ]);
  });
  it('parses stored JSON back into draft parts', () => {
    const back = draftSplitsFromJson(JSON.stringify(splitsPayload(parts)))!;
    expect(back[1].amount).toBe('');
    expect(back[0].journalId).toBe('41');
    expect(back[1]).not.toHaveProperty('journalId');
  });
  it('malformed or single-part stored values read as not split instead of throwing', () => {
    expect(draftSplitsFromJson(null)).toBeNull();
    expect(draftSplitsFromJson('{oops')).toBeNull();
    expect(draftSplitsFromJson('[{"amount":null}]')).toBeNull();
    expect(draftSplitsFromJson('[1,2]')).toBeNull();
  });
});

describe('addPart', () => {
  it('inserts before the remainder part, which keeps its identity and stays last', () => {
    const rest = { amount: '', note: '', category: 'Groceries', tags: ['g'], journalId: '42' };
    const out = addPart([{ amount: '3.500', note: '', category: 'Sweets', tags: [] }, rest]);
    expect(out).toHaveLength(3);
    expect(out[1]).toEqual({ amount: '', note: '', category: '', tags: [] });
    expect(out[2]).toBe(rest);
  });
});

describe('halfOfTotal', () => {
  it('even total', () => expect(halfOfTotal('20.000')).toBe('10.000'));
  it('odd minor unit floors, the remainder takes the extra', () => {
    expect(halfOfTotal('20.001')).toBe('10.000');
    expect(checkSplit('20.001', ['10.000']).rest).toBe('10.001');
  });
  it('33.750 halves exactly', () => expect(halfOfTotal('33.750')).toBe('16.875'));
  it('whole-number total stays whole: 25 -> 12 + 13', () => {
    expect(halfOfTotal('25')).toBe('12');
    expect(checkSplit('25', ['12']).rest).toBe('13');
  });
  it('never adds decimal places', () => expect(halfOfTotal('0.03')).toBe('0.01'));
  it('null for invalid or too-small totals', () => {
    for (const bad of ['', 'abc', '0', '-4', '0.001', '1']) expect(halfOfTotal(bad)).toBeNull();
  });
});

describe('seedSplit', () => {
  it('copies category and tags into both parts, with independent tag arrays', () => {
    const tags = ['a', 'b'];
    const [p1, p2] = seedSplit('Groceries', tags);
    expect(p1).toEqual({ amount: '', note: '', category: 'Groceries', tags: ['a', 'b'] });
    expect(p2).toEqual(p1);
    expect(p1.tags).not.toBe(p2.tags);
    expect(p1.tags).not.toBe(tags);
    p1.tags.push('x');
    expect(p2.tags).toEqual(['a', 'b']);
  });
  it('a row with no category or tags seeds empty parts', () => {
    expect(seedSplit('', [])).toEqual([
      { amount: '', note: '', category: '', tags: [] },
      { amount: '', note: '', category: '', tags: [] },
    ]);
  });
});
