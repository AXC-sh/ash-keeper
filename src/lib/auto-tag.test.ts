import { describe, it, expect } from 'vitest';
import { matchAutoTagRules, type AutoTagRuleRow } from './auto-tag.js';

// Pure-matcher coverage, shaped like resolve-accounts.test.ts. No DB — the
// DB-backed seeding behaviour lives in auto-tag-seed.test.ts.
function rule(overrides: Partial<AutoTagRuleRow> & { id: number }): AutoTagRuleRow {
  return {
    messageTypeId: 7,
    fromAccount: 'Main Card',
    toAccount: 'Fooddash',
    category: null,
    tags: null,
    ...overrides,
  };
}

const fooddash = { typeId: 7, resolvedFrom: 'Main Card', resolvedTo: 'Fooddash' };

describe('matchAutoTagRules — matching', () => {
  it('returns an empty match when there are no rules', () => {
    expect(matchAutoTagRules(fooddash, [])).toEqual({ category: null, tags: [], matchedRuleIds: [], categoryRuleId: null });
  });

  it('matches when all three criteria line up', () => {
    const result = matchAutoTagRules(fooddash, [rule({ id: 1, category: '🍽️ Takeout' })]);
    expect(result.category).toBe('🍽️ Takeout');
    expect(result.matchedRuleIds).toEqual([1]);
  });

  it('does not match on a different message type', () => {
    const result = matchAutoTagRules(fooddash, [rule({ id: 1, messageTypeId: 8, category: '🍽️ Takeout' })]);
    expect(result.matchedRuleIds).toEqual([]);
  });

  it('does not match on a different from account', () => {
    const result = matchAutoTagRules(fooddash, [rule({ id: 1, fromAccount: 'Home Account', category: 'x' })]);
    expect(result.matchedRuleIds).toEqual([]);
  });

  it('does not match on a different to account', () => {
    const result = matchAutoTagRules(fooddash, [rule({ id: 1, toAccount: 'Kebab Place', category: 'x' })]);
    expect(result.matchedRuleIds).toEqual([]);
  });

  it('never matches when the message has no type', () => {
    const result = matchAutoTagRules({ ...fooddash, typeId: null }, [rule({ id: 1, category: 'x' })]);
    expect(result.matchedRuleIds).toEqual([]);
  });

  it('never matches a set criterion against a null message side', () => {
    expect(matchAutoTagRules({ ...fooddash, resolvedFrom: null }, [rule({ id: 1, category: 'x' })]).matchedRuleIds).toEqual([]);
    expect(matchAutoTagRules({ ...fooddash, resolvedTo: null }, [rule({ id: 1, category: 'x' })]).matchedRuleIds).toEqual([]);
  });

  it('trims both sides before comparing', () => {
    const result = matchAutoTagRules(
      { typeId: 7, resolvedFrom: '  Main Card', resolvedTo: 'Fooddash  ' },
      [rule({ id: 1, fromAccount: 'Main Card  ', toAccount: '  Fooddash', category: '🍽️ Takeout' })],
    );
    expect(result.category).toBe('🍽️ Takeout');
  });

  // Twin of resolve-accounts.test.ts's case-sensitivity guard on
  // findAccountOverride — the two must move together if this is ever
  // revisited.
  it('is case-SENSITIVE — a casing mismatch does not match', () => {
    expect(matchAutoTagRules(fooddash, [rule({ id: 1, fromAccount: 'MAIN CARD', category: 'x' })]).matchedRuleIds).toEqual([]);
    expect(matchAutoTagRules(fooddash, [rule({ id: 1, toAccount: 'fooddash', category: 'x' })]).matchedRuleIds).toEqual([]);
  });
});

// Owner Decision 2. Unreachable through the app (Decision 3 + the unique
// index make two rules with identical criteria impossible), built and
// tested anyway as the documented tie-break for a hand-edited DB row and so
// the matcher stays correct if wildcards are ever allowed — which is also
// why these tests pass rule arrays the real table could not hold.
describe('matchAutoTagRules — conflict resolution', () => {
  it('takes the category from the most specific matching rule', () => {
    const result = matchAutoTagRules(fooddash, [
      rule({ id: 1, fromAccount: null, toAccount: null, category: 'Broad' }),
      rule({ id: 2, category: 'Specific' }),
    ]);
    expect(result.category).toBe('Specific');
    expect(result.matchedRuleIds).toEqual([1, 2]);
  });

  it('breaks a specificity tie by lowest id (oldest wins)', () => {
    const result = matchAutoTagRules(fooddash, [
      rule({ id: 5, category: 'Newer' }),
      rule({ id: 2, category: 'Older' }),
    ]);
    expect(result.category).toBe('Older');
  });

  it('does not let a more specific rule with no category suppress a less specific rule that has one', () => {
    const result = matchAutoTagRules(fooddash, [
      rule({ id: 1, fromAccount: null, toAccount: null, category: 'Broad' }),
      rule({ id: 2, tags: '["🪙 Reconcilable"]' }),
    ]);
    expect(result.category).toBe('Broad');
    expect(result.tags).toEqual(['🪙 Reconcilable']);
  });

  it('treats a whitespace-only rule category as setting no category', () => {
    const result = matchAutoTagRules(fooddash, [
      rule({ id: 1, fromAccount: null, toAccount: null, category: 'Broad' }),
      rule({ id: 2, category: '   ' }),
    ]);
    expect(result.category).toBe('Broad');
  });

  it('trims the winning category', () => {
    expect(matchAutoTagRules(fooddash, [rule({ id: 1, category: '  🍽️ Takeout  ' })]).category).toBe('🍽️ Takeout');
  });

  it('unions tags across every matching rule, ordered by rule id then array order', () => {
    const result = matchAutoTagRules(fooddash, [
      rule({ id: 4, tags: '["c","d"]' }),
      rule({ id: 1, tags: '["a","b"]' }),
    ]);
    expect(result.tags).toEqual(['a', 'b', 'c', 'd']);
  });

  it('dedupes unioned tags after trimming, and drops empties', () => {
    const result = matchAutoTagRules(fooddash, [
      rule({ id: 1, tags: '["🪙 Reconcilable","  ",""]' }),
      rule({ id: 2, tags: '["🪙 Reconcilable ","shared"]' }),
    ]);
    expect(result.tags).toEqual(['🪙 Reconcilable', 'shared']);
  });

  it('degrades malformed rule tag JSON to no tags rather than throwing', () => {
    const result = matchAutoTagRules(fooddash, [
      rule({ id: 1, tags: 'not json', category: 'still applies' }),
      rule({ id: 2, tags: '{"not":"an array"}' }),
    ]);
    expect(result.tags).toEqual([]);
    expect(result.category).toBe('still applies');
    expect(result.matchedRuleIds).toEqual([1, 2]);
  });
});
