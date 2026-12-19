// #273 — report computation. Made-up names and amounts only.
import { describe, it, expect } from 'vitest';
import { computeSettlement, computeTotals, formatMinor, matches, searchQuery, currencyDecimals, type Split, type ReportFilter } from './reports.js';

let n = 0;
const line = (type: string, date: string, amount: string, extra: Partial<Split> = {}): Split => ({
  id: String(++n), type, date, amount, currency: 'JOD', foreignAmount: null, foreignCurrency: null,
  tags: [], category: null, source: 'Placeholder Bank', destination: `Shop ${n}`, ...extra,
});
const exp = (date: string, amount: string, extra: Partial<Split> = {}) => line('withdrawal', date, amount, extra);
const paid = (date: string, amount: string) => line('deposit', date, amount, { source: 'Placeholder Payer' });
const F = (f: Partial<ReportFilter>): ReportFilter => ({ type: null, tag: null, category: null, from: null, to: null, ...f });

describe('computeSettlement', () => {
  it('overpayment carries forward as a negative carried-over amount', () => {
    const s = computeSettlement(
      [exp('2031-01-05T10:00:00+02:00', '100.000'), exp('2031-02-03T10:00:00+02:00', '30.500'), exp('2031-02-10T10:00:00+02:00', '19.500')],
      [paid('2031-02-01T10:00:00+02:00', '120.000')],
      'JOD',
    );
    expect(s).toMatchObject({
      owed: '30.000', sinceTotal: '50.000', sinceCount: 2, carriedOver: '-20.000',
      lastSettlement: { date: '2031-02-01T10:00:00+02:00', amount: '120.000' },
    });
    expect(s.items.map((e) => e.amount)).toEqual(['19.500', '30.500']); // newest first
  });

  it('underpayment carries forward as a positive amount; the latest settlement is the boundary', () => {
    const s = computeSettlement(
      [exp('2031-01-05T10:00:00+02:00', '100.000'), exp('2031-03-02T09:00:00+02:00', '10.000')],
      [paid('2031-01-20T10:00:00+02:00', '20.000'), paid('2031-03-01T10:00:00+02:00', '40.000')], // older first: the latest wins, not the first
      'JOD',
    );
    expect(s).toMatchObject({ owed: '50.000', sinceTotal: '10.000', sinceCount: 1, carriedOver: '40.000' });
    expect(s.lastSettlement?.amount).toBe('40.000');
  });

  it('with no settlement yet, everything is owed and nothing is carried over', () => {
    const s = computeSettlement([exp('2031-01-05T10:00:00+02:00', '12.345'), exp('2031-01-06T10:00:00+02:00', '0.655')], [], 'JOD');
    expect(s).toMatchObject({ owed: '13.000', sinceTotal: '13.000', sinceCount: 2, carriedOver: '0.000', lastSettlement: null });
  });

  it('an expense earlier on the settlement day is before it; compares instants, not offset text', () => {
    const s = computeSettlement(
      // 13:00Z (before) and 15:00Z (after); their text sorts the other way round.
      [exp('2031-04-01T16:00:00+03:00', '5.000'), exp('2031-04-01T15:00:00+00:00', '7.000')],
      [paid('2031-04-01T15:30:00+01:00', '1.000')], // 14:30Z
      'JOD',
    );
    expect(s.items.map((e) => e.amount)).toEqual(['7.000']);
  });

  it('an expense at the same instant as the settlement is covered by it; the list and since total agree', () => {
    const s = computeSettlement(
      [exp('2031-04-01T14:30:00+00:00', '2.000'), exp('2031-04-01T16:30:00+02:00', '3.000'), exp('2031-04-02T10:00:00+00:00', '4.000')],
      [paid('2031-04-01T15:30:00+01:00', '1.000')], // the same instant as the first two
      'JOD',
    );
    expect(s).toMatchObject({ owed: '8.000', sinceTotal: '4.000', sinceCount: 1, carriedOver: '4.000' });
    expect(s.items.map((i) => i.amount)).toEqual(['4.000']);
  });

  it('a line matching both filters is a payment only, not also an expense', () => {
    const payment = paid('2031-02-01T10:00:00+02:00', '5.000');
    const s = computeSettlement([exp('2031-01-05T10:00:00+02:00', '10.000'), payment], [payment], 'JOD');
    expect(s).toMatchObject({ owed: '5.000', sinceCount: 0, carriedOver: '5.000', lastSettlement: { amount: '5.000' } });
  });

  it('a line in another currency with no converted amount stays out and is listed separately', () => {
    const s = computeSettlement(
      [exp('2031-01-05T10:00:00+02:00', '10.000'), exp('2031-01-06T10:00:00+02:00', '25.50', { currency: 'USD' })],
      [],
      'JOD',
    );
    expect(s).toMatchObject({ owed: '10.000', sinceCount: 1, otherCurrencies: [{ currency: 'USD', amount: '25.50', count: 1 }] });
  });

  it('a line in another currency counts by its converted amount when that is in the report currency', () => {
    const s = computeSettlement(
      [exp('2031-01-06T10:00:00+02:00', '25.50', { currency: 'USD', foreignCurrency: 'JOD', foreignAmount: '18.080' })],
      [],
      'JOD',
    );
    expect(s).toMatchObject({ owed: '18.080', otherCurrencies: [] });
  });
});

describe('computeTotals', () => {
  const lines = [
    exp('2031-02-28T23:30:00+02:00', '1.000', { category: 'Food' }),
    exp('2031-03-01T00:10:00+02:00', '2.000', { category: 'Food' }),
    exp('2031-03-15T10:00:00+02:00', '3.500', { category: 'Fuel' }),
    exp('2031-03-31T23:50:00+02:00', '4.000', { category: null }),
    exp('2031-04-01T00:00:00+02:00', '8.000', { category: 'Food' }),
  ];

  it('sums lines whose own date is in the inclusive range, newest first', () => {
    const t = computeTotals(lines, 'JOD', '2031-03-01', '2031-03-31', 'none');
    expect(t).toMatchObject({ total: '9.500', count: 3, groups: [] });
    expect(t.items.map((i) => i.amount)).toEqual(['4.000', '3.500', '2.000']);
  });

  it('groups by category (no category = empty key)', () => {
    const t = computeTotals(lines, 'JOD', '2031-03-01', '2031-03-31', 'category');
    expect(t.groups).toEqual([{ key: '', total: '4.000', count: 1 }, { key: 'Food', total: '2.000', count: 1 }, { key: 'Fuel', total: '3.500', count: 1 }]);
  });

  it('groups by month, newest month first', () => {
    const t = computeTotals(lines, 'JOD', '2031-02-01', '2031-04-30', 'month');
    expect(t.groups).toEqual([
      { key: '2031-04', total: '8.000', count: 1 },
      { key: '2031-03', total: '9.500', count: 3 },
      { key: '2031-02', total: '1.000', count: 1 },
    ]);
  });
});

describe('matches', () => {
  it('a tag matches only the split line that carries it', () => {
    expect(matches(exp('2031-01-01T00:00:00Z', '1', { tags: ['Shared'] }), F({ tag: 'Shared' }))).toBe(true);
    expect(matches(exp('2031-01-01T00:00:00Z', '1', { tags: [] }), F({ tag: 'Shared' }))).toBe(false);
  });

  it('every set field must match; empty fields match anything', () => {
    const s = exp('2031-01-01T00:00:00Z', '1', { category: 'Food', source: 'Card', destination: 'Cafe' });
    expect(matches(s, F({}))).toBe(true);
    expect(matches(s, F({ type: 'withdrawal', category: 'Food', from: 'Card', to: 'Cafe' }))).toBe(true);
    expect(matches(s, F({ type: 'deposit' }))).toBe(false);
    expect(matches(s, F({ to: 'Other' }))).toBe(false);
  });
});

describe('searchQuery', () => {
  it('uses Firefly operator names, quotes values, and widens the date range by two days', () => {
    expect(searchQuery(F({ type: 'deposit', tag: 'A "b"', category: 'C', from: 'D', to: 'E' }), { start: '2031-03-01', end: '2031-03-31' }))
      .toBe('transaction_type:deposit tag_is:"A \\"b\\"" category_is:"C" source_account_is:"D" destination_account_is:"E" date_after:2031-02-27 date_before:2031-04-02');
  });
});

describe('formatting', () => {
  it('formats negatives below one unit', () => {
    expect(formatMinor(-360, 3)).toBe('-0.360');
    expect(formatMinor(5, 2)).toBe('0.05');
  });
  it('takes minor units from ISO 4217', () => {
    expect([currencyDecimals('JOD'), currencyDecimals('USD'), currencyDecimals('JPY')]).toEqual([3, 2, 0]);
  });
});
