import { describe, it, expect } from 'vitest';
import {
  parseSplitsInput, parseStoredSplits, splitAmounts, splitRemainder, withResponseJournalIds, assignJournalIds,
  SplitError, type SplitPart,
} from './splits.js';

const part = (amount: string | null, extra: Partial<SplitPart> = {}): SplitPart =>
  ({ amount, note: '', category: null, tags: [], ...extra });

describe('splitAmounts', () => {
  it.each([
    ['20.000', ['3.500'], ['3.500', '16.500']],
    ['10', ['3.333', '3.333'], ['3.333', '3.333', '3.334']],
    ['10.000', ['3.333', '3.333'], ['3.333', '3.333', '3.334']],
    ['20', ['3.5'], ['3.5', '16.5']],
    ['0.3', ['0.1', '0.1'], ['0.1', '0.1', '0.1']], // float math would give 0.09999999999999998
    ['42.500', ['42.499'], ['42.499', '0.001']],
  ])('total %s with fixed %j → %j', (total, fixed, expected) => {
    const parts = [...fixed.map((a) => part(a)), part(null)];
    expect(splitAmounts(parts, total)).toEqual(expected);
    expect(splitRemainder(total, fixed)).toBe(expected[expected.length - 1]);
  });

  it('refuses a zero or negative remainder', () => {
    expect(() => splitAmounts([part('20.000'), part(null)], '20.000')).toThrow(SplitError);
    expect(() => splitAmounts([part('15'), part('6'), part(null)], '20')).toThrow(/reaches or exceeds/);
  });

  it('refuses a row with no amount and a non-positive fixed amount', () => {
    expect(() => splitAmounts([part('1'), part(null)], null)).toThrow(SplitError);
    expect(() => splitRemainder('20', ['0'])).toThrow(SplitError);
  });
});

describe('parseSplitsInput', () => {
  const ok = [part('3.500', { category: 'Sweets', tags: ['x'] }), part(null)];

  it('accepts a valid split and drops unknown keys', () => {
    expect(parseSplitsInput([{ ...ok[0], junk: 1 }, ok[1]])).toEqual(ok);
  });

  it.each([
    ['not an array', 'nope'],
    ['fewer than 2 parts', [part(null)]],
    ['missing non-last amount', [part(null), part(null)]],
    ['non-positive amount', [part('0.000'), part(null)]],
    ['negative amount', [part('-1'), part(null)]],
    ['non-decimal amount', [part('1,5'), part(null)]],
    ['numeric (not string) amount', [{ ...part(null), amount: 1.5 }, part(null)]],
    ['last amount set', [part('1'), part('2')]],
    ['tags not string[]', [{ ...part('1'), tags: [1] }, part(null)]],
    ['category not string', [{ ...part('1'), category: 5 }, part(null)]],
    ['note missing', [{ amount: '1', category: null, tags: [] }, part(null)]],
    ['note not a string', [{ ...part('1'), note: 3 }, part(null)]],
    ['stale description key', [{ ...part('1'), description: 'x' }, part(null)]],
    ['non-numeric journalId', [part('1', { journalId: 'abc' }), part(null)]],
  ])('rejects %s', (_label, value) => {
    expect(typeof parseSplitsInput(value)).toBe('string');
  });

  it('parseStoredSplits throws SplitError on bad stored JSON, null passes through', () => {
    expect(parseStoredSplits(null)).toBeNull();
    expect(() => parseStoredSplits('{oops')).toThrow(SplitError);
    expect(() => parseStoredSplits('[]')).toThrow(SplitError);
  });
});

const ffBody = (journals: { transaction_journal_id?: string; order?: unknown }[]) =>
  JSON.stringify({ data: { id: '9', attributes: { transactions: journals } } });

describe('withResponseJournalIds', () => {
  it('maps journal ids by `order`, not by array position (Firefly sorts id DESC within equal order)', () => {
    const body = ffBody([
      { transaction_journal_id: '102', order: 2 },
      { transaction_journal_id: '101', order: 1 },
      { transaction_journal_id: '100', order: 0 },
    ]);
    const parts = [part('1', { journalId: '5' }), part('2'), part(null)];
    expect(withResponseJournalIds(parts, body).map((p) => p.journalId)).toEqual(['100', '101', '102']);
  });

  it.each([
    ['no attributes', JSON.stringify({ data: { id: '9' } })],
    ['missing order', ffBody([{ transaction_journal_id: '100' }, { transaction_journal_id: '101', order: 1 }])],
    ['null order', ffBody([{ transaction_journal_id: '100', order: null }, { transaction_journal_id: '101', order: 1 }])],
    ['colliding order (Firefly default 0)', ffBody([{ transaction_journal_id: '101', order: 0 }, { transaction_journal_id: '100', order: 0 }])],
    ['out-of-range order', ffBody([{ transaction_journal_id: '100', order: 0 }, { transaction_journal_id: '101', order: 5 }])],
    ['journal count mismatch', ffBody([{ transaction_journal_id: '100', order: 0 }])],
  ])('stores no ids rather than wrong ones: %s', (_label, body) => {
    const parts = [part('1', { journalId: '5' }), part(null, { journalId: '6' })];
    expect(withResponseJournalIds(parts, body).map((p) => p.journalId)).toEqual([undefined, undefined]);
  });
});

describe('assignJournalIds', () => {
  it.each([
    ['valid ids kept', [{ journalId: '1' }, { journalId: '2' }], ['1', '2'], ['1', '2']],
    ['unsplit row takes the first group journal', [{}], ['1', '2', '3'], ['1']],
    ['new parts fill from unused journals in order', [{}, { journalId: '2' }, {}], ['1', '2', '3'], ['1', '2', '3']],
    ['more parts than journals: the extra is created', [{ journalId: '1' }, {}, {}], ['1', '2'], ['1', '2', undefined]],
    ['duplicate client id: only the first keeps it', [{ journalId: '1' }, { journalId: '1' }], ['1', '2'], ['1', '2']],
    ['stale/foreign id replaced by an unused journal', [{ journalId: '999' }, { journalId: '2' }], ['1', '2'], ['1', '2']],
    ['ids reused in a different order are honoured', [{ journalId: '2' }, { journalId: '1' }], ['1', '2'], ['2', '1']],
  ])('%s', (_label, parts, group, expected) => {
    expect(assignJournalIds(parts, group)).toEqual(expected);
  });
});
