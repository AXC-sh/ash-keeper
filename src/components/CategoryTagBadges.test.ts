import { describe, it, expect } from 'vitest';
// parseTags moved to src/lib/tags.ts and is tested there; the
// re-export this file's component keeps is guarded by tags.test.ts.
import { firstGrapheme, categoryTooltipText, tagsTooltipText } from './CategoryTagBadges.js';

describe('firstGrapheme', () => {
  it('returns the first character of a plain-text value', () => {
    expect(firstGrapheme('Groceries')).toBe('G');
  });

  it('returns a leading emoji whole, not half a surrogate pair', () => {
    expect(firstGrapheme('🚗 Commute')).toBe('🚗');
  });

  it('trims leading whitespace before extracting', () => {
    expect(firstGrapheme('  Cash')).toBe('C');
  });

  it('returns null for null, empty, or whitespace-only values', () => {
    expect(firstGrapheme(null)).toBeNull();
    expect(firstGrapheme(undefined)).toBeNull();
    expect(firstGrapheme('')).toBeNull();
    expect(firstGrapheme('   ')).toBeNull();
  });
});

describe('categoryTooltipText', () => {
  it('returns the category text as-is when set', () => {
    expect(categoryTooltipText('Groceries')).toBe('Groceries');
  });

  it('falls back to the placeholder for null', () => {
    expect(categoryTooltipText(null)).toBe('No category set');
  });

  it('falls back to the placeholder for an empty string, not a blank tooltip', () => {
    // QA-found gap (#237 verification): edit.ts has no ''→null coercion for
    // category (unlike tags' empty-array→null), so a cleared-and-saved
    // category field reaches this component as '' rather than null.
    expect(categoryTooltipText('')).toBe('No category set');
  });
});

describe('tagsTooltipText', () => {
  it('joins multiple tags with a comma', () => {
    expect(tagsTooltipText(['recurring', 'shared'])).toBe('recurring, shared');
  });

  it('falls back to the placeholder for an empty list', () => {
    expect(tagsTooltipText([])).toBe('No tags set');
  });
});
