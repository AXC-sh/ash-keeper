import { describe, it, expect } from 'vitest';
import { needsCurrencyOverride, resolvedCurrencyText } from './CurrencyLabel.js';

// Currency-overrides inline mapper (Amount cell) — needsCurrencyOverride is
// the predicate deciding whether the Review/History Amount cell shows the
// override affordance icon at all. It's a thin wrapper around
// normalizeExtractedCurrency (already exhaustively covered in
// firefly.test.ts), so this only checks the "show icon or not" boundary
// itself rather than re-deriving normalizeExtractedCurrency's own cases.
describe('needsCurrencyOverride (currency-overrides inline mapper)', () => {
  it('is false for a plain ISO code — no icon on an already-clean row', () => {
    expect(needsCurrencyOverride('USD', {})).toBe(false);
    expect(needsCurrencyOverride('jod', {})).toBe(false);
  });

  it('is false once a mapping exists in the overrides registry', () => {
    const overrides = { 'دينار أردني': 'JOD' };
    expect(needsCurrencyOverride('دينار أردني', overrides)).toBe(false);
  });

  it('is true for unrecognized raw text with no matching override', () => {
    expect(needsCurrencyOverride('دينار أردني', {})).toBe(true);
    expect(needsCurrencyOverride('some unmapped currency name', {})).toBe(true);
  });

  it('is false for null/empty raw text — nothing to map', () => {
    expect(needsCurrencyOverride(null, {})).toBe(false);
  });
});

describe('resolvedCurrencyText', () => {
  it('falls back to the raw text when unresolved, so the cell never renders blank', () => {
    expect(resolvedCurrencyText('دينار أردني', {})).toBe('دينار أردني');
  });

  it('resolves through the overrides registry once mapped', () => {
    expect(resolvedCurrencyText('دينار أردني', { 'دينار أردني': 'JOD' })).toBe('JOD');
  });
});
