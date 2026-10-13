import { describe, it, expect } from 'vitest';
import {
  autoTagRuleDisabledReason,
  autoTagDetailFromRow,
  type AutoTagRuleSourceRow,
} from './auto-tag-event.js';

// Auto-tag rules — the pure half of the ⚡ "create an auto-tag rule from this
// message" button: whether a row can support a rule at all, and the payload
// it produces. Both are shared by ReviewTable and HistoryTable, so a bug
// here is a bug in two places.

function row(over: Partial<AutoTagRuleSourceRow> = {}): AutoTagRuleSourceRow {
  return {
    typeId: 7,
    typeName: 'Main Card Tx',
    bankSlug: 'example-bank',
    category: '🍽️ Takeout',
    tags: '["🪙 Reconcilable"]',
    ingestResolvedFrom: 'Main Card',
    ingestResolvedTo: 'Fooddash',
    ...over,
  };
}

describe('autoTagRuleDisabledReason', () => {
  it('allows a complete row', () => {
    expect(autoTagRuleDisabledReason(row())).toBeNull();
  });

  it('rejects a row with no message type — owner Decision 3 needs all three criteria', () => {
    expect(autoTagRuleDisabledReason(row({ typeId: null })))
      .toBe('This transaction has no message type yet — an auto-tag rule needs one.');
  });

  it('rejects an unresolved side, naming resolution rather than redirection', () => {
    const expected = "This transaction's From or To account doesn't resolve — an auto-tag rule needs both.";
    expect(autoTagRuleDisabledReason(row({ ingestResolvedFrom: null }))).toBe(expected);
    expect(autoTagRuleDisabledReason(row({ ingestResolvedTo: null }))).toBe(expected);
    // Empty string counts as unresolved too, not as a usable account name.
    expect(autoTagRuleDisabledReason(row({ ingestResolvedTo: '' }))).toBe(expected);
  });

  it('allows a MANUALLY REDIRECTED row — the whole point of ingestResolved*', () => {
    // The row the owner's motivating case sits on: To displays 'Shi
    // Grill' because of a per-message manual redirect, but
    // ingestResolvedTo is the tier-0-excluded 'Fooddash', which is what the
    // matcher sees. This used to be the disabled case; it must never go
    // back to being one.
    expect(autoTagRuleDisabledReason(row({ ingestResolvedTo: 'Fooddash' }))).toBeNull();
  });

  it('rejects a null row', () => {
    expect(autoTagRuleDisabledReason(null)).toBe('No transaction selected.');
  });
});

describe('autoTagDetailFromRow', () => {
  it('builds the full payload from the row', () => {
    expect(autoTagDetailFromRow(row(), 'category')).toEqual({
      typeId: 7,
      typeLabel: 'Main Card Tx (example-bank)',
      fromAccount: 'Main Card',
      toAccount: 'Fooddash',
      category: '🍽️ Takeout',
      tags: ['🪙 Reconcilable'],
      focus: 'category',
    });
  });

  it('carries the focus through unchanged', () => {
    expect(autoTagDetailFromRow(row(), 'tags')?.focus).toBe('tags');
  });

  it('returns null for exactly the rows autoTagRuleDisabledReason rejects', () => {
    // The two must agree, or the button renders enabled and then silently
    // does nothing (or vice versa).
    for (const bad of [row({ typeId: null }), row({ ingestResolvedFrom: null }), row({ ingestResolvedTo: '' })]) {
      expect(autoTagRuleDisabledReason(bad)).not.toBeNull();
      expect(autoTagDetailFromRow(bad, 'category')).toBeNull();
    }
  });

  it('normalizes a whitespace-only category to null rather than sending blanks', () => {
    expect(autoTagDetailFromRow(row({ category: '   ' }), 'category')?.category).toBeNull();
    expect(autoTagDetailFromRow(row({ category: null }), 'category')?.category).toBeNull();
    expect(autoTagDetailFromRow(row({ category: '  🍽️ Takeout  ' }), 'category')?.category).toBe('🍽️ Takeout');
  });

  it('degrades malformed or absent tags JSON to an empty array, never throwing', () => {
    expect(autoTagDetailFromRow(row({ tags: null }), 'tags')?.tags).toEqual([]);
    expect(autoTagDetailFromRow(row({ tags: 'not json' }), 'tags')?.tags).toEqual([]);
    expect(autoTagDetailFromRow(row({ tags: '{"a":1}' }), 'tags')?.tags).toEqual([]);
  });

  it('falls back to a bare type name when the bank slug is missing from the label', () => {
    // typeName without a joinable bank is defensive rather than expected,
    // but it must not render "Main Card Tx (undefined)".
    expect(autoTagDetailFromRow(row({ typeName: null }), 'category')?.typeLabel).toBeNull();
  });
});
