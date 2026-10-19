import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  buildTransactionPayload, normalizeFireflyUrl, normalizeExtractedDate, normalizeExtractedCurrency,
  updateTransaction, deleteTransaction, FireflyPostError, withExplicitClears,
  postTransaction, testConnection, listAccounts, fireflyErrorDetail, fireflyStatusHeader, FireflyConnectionError,
} from './firefly.js';

describe('buildTransactionPayload', () => {
  const base = {
    id: 101,
    smsTs: '2031-06-06T10:32:00+03:00',
    smsBody: 'A Trx using Card XXXX1234 for JOD 42.500 at SUPERMART',
    extractedAmount: '42.500',
    extractedCurrency: 'JOD',
    computedBaseAmount: null,
  };

  it('builds a basic withdrawal payload', () => {
    const result = buildTransactionPayload(
      base,
      { name: 'Card purchase', direction: 'withdrawal' },
      'Main Card',
      'SUPERMART',
    );
    expect(result.transactions).toHaveLength(1);
    const tx = result.transactions[0];
    expect(tx.type).toBe('withdrawal');
    expect(tx.date).toBe('2031-06-06T10:32:00+03:00');
    expect(tx.amount).toBe('42.500');
    expect(tx.description).toBe('Card purchase');
    expect(tx.source_name).toBe('Main Card');
    expect(tx.destination_name).toBe('SUPERMART');
    expect(tx.currency_code).toBe('JOD');
    expect(tx.foreign_amount).toBeUndefined();
  });

  it('uses computed_base_amount + foreign fields when available', () => {
    const tx = buildTransactionPayload(
      { ...base, computedBaseAmount: '15.750' },
      { name: 'Card purchase', direction: 'withdrawal' },
      'Main Card',
      null,
    ).transactions[0];
    expect(tx.amount).toBe('15.750');
    expect(tx.foreign_amount).toBe('42.500');
    expect(tx.foreign_currency_code).toBe('JOD');
    expect(tx.currency_code).toBeUndefined();
  });

  it('handles null accounts', () => {
    const tx = buildTransactionPayload(
      base,
      { name: 'Card purchase', direction: 'withdrawal' },
      null,
      null,
    ).transactions[0];
    expect(tx.source_name).toBeUndefined();
    expect(tx.destination_name).toBeUndefined();
  });

  it('falls back to the full unsliced smsTs (not just its date) when extractedDate is absent', () => {
    const tx = buildTransactionPayload(
      { ...base, smsTs: '2031-12-31T23:59:00+03:00' },
      { name: 'Transfer', direction: 'transfer' },
      'Home Account',
      'Savings Jar',
    ).transactions[0];
    expect(tx.date).toBe('2031-12-31T23:59:00+03:00');
  });

  it('uses extractedDate over smsTs\'s date when present — smsTs is receipt time, not transaction time', () => {
    const tx = buildTransactionPayload(
      { ...base, smsTs: '2031-07-13T19:21:16+03:00', extractedDate: '10-Jul-2031' },
      { name: 'Main Card Tx', direction: 'withdrawal' },
      'Main Card',
      null,
    ).transactions[0];
    // No extractedTime available — date must still come from extractedDate
    // (the live-confirmed fix), borrowing smsTs's own clock-time
    // (owner decision) rather than collapsing to midnight.
    expect(tx.date).toBe('2031-07-10T19:21:16+03:00');
  });

  it('combines extractedDate + extractedTime, using smsTs\'s own offset', () => {
    const tx = buildTransactionPayload(
      { ...base, smsTs: '2031-07-13T19:21:16+03:00', extractedDate: '10-Jul-2031', extractedTime: '14:23' },
      { name: 'Main Card Tx', direction: 'withdrawal' },
      'Main Card',
      null,
    ).transactions[0];
    expect(tx.date).toBe('2031-07-10T14:23:00+03:00');
  });

  it('borrows both clock-time and offset from smsTs when extractedTime is absent, across timezones', () => {
    const tx = buildTransactionPayload(
      { ...base, smsTs: '2031-07-13T19:21:16-05:00', extractedDate: '10-Jul-2031' },
      { name: 'Main Card Tx', direction: 'withdrawal' },
      'Main Card',
      null,
    ).transactions[0];
    expect(tx.date).toBe('2031-07-10T19:21:16-05:00');
  });

  it('reads the offset from smsTs itself, not a hardcoded timezone', () => {
    const tx = buildTransactionPayload(
      { ...base, smsTs: '2031-07-13T19:21:16-05:00', extractedDate: '10-Jul-2031', extractedTime: '14:23' },
      { name: 'Main Card Tx', direction: 'withdrawal' },
      'Main Card',
      null,
    ).transactions[0];
    expect(tx.date).toBe('2031-07-10T14:23:00-05:00');
  });

  it('ignores a malformed extractedTime and falls back to smsTs\'s clock-time, still keeping extractedDate', () => {
    const tx = buildTransactionPayload(
      { ...base, smsTs: '2031-07-13T19:21:16+03:00', extractedDate: '10-Jul-2031', extractedTime: 'not-a-time' },
      { name: 'Main Card Tx', direction: 'withdrawal' },
      'Main Card',
      null,
    ).transactions[0];
    expect(tx.date).toBe('2031-07-10T19:21:16+03:00');
  });

  it('normalizes every date format regex-builder.ts can tag (paired with a valid time)', () => {
    const cases: [string, string][] = [
      ['2031-07-10', '2031-07-10'],
      ['10/07/2031', '2031-07-10'],
      ['10-07-2031', '2031-07-10'],
      ['10.07.2031', '2031-07-10'],
      ['10-Jul-2031', '2031-07-10'],
      ['10-JUL-2031', '2031-07-10'],
      // HDD-TODO #155 — Arabic month name, Example Bank Jordan SMS format
      ['25-تموز-2031', '2031-07-25'],
    ];
    for (const [extractedDate, expected] of cases) {
      const tx = buildTransactionPayload(
        { ...base, extractedDate, extractedTime: '09:15' },
        { name: 'Card purchase', direction: 'withdrawal' },
        'Main Card',
        null,
      ).transactions[0];
      expect(tx.date).toBe(`${expected}T09:15:00+03:00`);
    }
  });

  it('item 9.11 (HDD-TODO #154/#155) — reproduces a real message: Arabic month + Arabic currency name, given the currency-overrides map', () => {
    const tx = buildTransactionPayload(
      {
        ...base,
        smsTs: '2031-07-25T12:00:00+03:00',
        extractedAmount: '1.00',
        extractedCurrency: 'دولار امريكي',
        extractedDate: '25-تموز-2031',
      },
      { name: 'Card Reversal', direction: 'deposit' },
      null,
      'Main Card',
      { 'دولار امريكي': 'USD', 'دولار أمريكي': 'USD', 'دينار أردني': 'JOD' },
    ).transactions[0];
    expect(tx.date).toBe('2031-07-25T12:00:00+03:00');
    expect(tx.currency_code).toBe('USD');
  });

  it('currency overrides feature — an Arabic currency name with no matching overrides-map entry (5th param omitted) resolves to no currency_code, not the raw text', () => {
    const tx = buildTransactionPayload(
      { ...base, extractedCurrency: 'دولار امريكي' },
      { name: 'Card purchase', direction: 'withdrawal' },
      'Main Card',
      'SUPERMART',
    ).transactions[0];
    expect(tx.currency_code).toBeUndefined();
  });

  it("currency overrides feature — interpolateDescription's {currency} placeholder still uses the raw extracted text, not the ISO-normalized code, regardless of the overrides map", () => {
    const tx = buildTransactionPayload(
      { ...base, extractedCurrency: 'دولار امريكي' },
      { name: 'Card purchase', direction: 'withdrawal', descriptionTemplate: '{amount} {currency}' },
      'Main Card',
      'SUPERMART',
      { 'دولار امريكي': 'USD' },
    ).transactions[0];
    expect(tx.description).toBe('42.500 دولار امريكي');
    expect(tx.currency_code).toBe('USD');
  });

  it('falls back to the full unsliced smsTs when extractedDate is present but unparseable', () => {
    const tx = buildTransactionPayload(
      { ...base, smsTs: '2031-06-06T10:32:00+03:00', extractedDate: '6Jun2031' },
      { name: 'Card purchase', direction: 'withdrawal' },
      'Main Card',
      null,
    ).transactions[0];
    expect(tx.date).toBe('2031-06-06T10:32:00+03:00');
  });

  it('interpolates a description template from extracted fields', () => {
    const tx = buildTransactionPayload(
      { ...base, extractedToAccount: 'SUPERMART', extractedCard: '1234' },
      { name: 'Card purchase', direction: 'withdrawal', descriptionTemplate: '{amount} {currency} at {to_account} (card {card})' },
      'Main Card',
      'SUPERMART',
    ).transactions[0];
    expect(tx.description).toBe('42.500 JOD at SUPERMART (card 1234)');
  });

  it('{merchant} is a permanent backward-compat alias for {to_account} (HDD-TODO #37 — existing stored templates may still use it)', () => {
    const tx = buildTransactionPayload(
      { ...base, extractedToAccount: 'SUPERMART', extractedCard: '1234' },
      { name: 'Card purchase', direction: 'withdrawal', descriptionTemplate: '{amount} {currency} at {merchant} (card {card})' },
      'Main Card',
      'SUPERMART',
    ).transactions[0];
    expect(tx.description).toBe('42.500 JOD at SUPERMART (card 1234)');
  });

  it('drops a placeholder with nothing extracted for it rather than posting it literally', () => {
    const tx = buildTransactionPayload(
      base,
      { name: 'Card purchase', direction: 'withdrawal', descriptionTemplate: 'Purchase at {merchant}' },
      'Main Card',
      'SUPERMART',
    ).transactions[0];
    expect(tx.description).toBe('Purchase at');
  });

  it('falls back to the type name when the template resolves to nothing', () => {
    const tx = buildTransactionPayload(
      base,
      { name: 'Card purchase', direction: 'withdrawal', descriptionTemplate: '{merchant}' },
      'Main Card',
      'SUPERMART',
    ).transactions[0];
    expect(tx.description).toBe('Card purchase');
  });

  it('interpolates {sms} with the full raw SMS body', () => {
    const tx = buildTransactionPayload(
      base,
      { name: 'Card purchase', direction: 'withdrawal', descriptionTemplate: '{sms}' },
      'Main Card',
      'SUPERMART',
    ).transactions[0];
    expect(tx.description).toBe(base.smsBody);
  });

  it('uses a static description template with no tags unchanged', () => {
    const tx = buildTransactionPayload(
      base,
      { name: 'Card purchase', direction: 'withdrawal', descriptionTemplate: 'Groceries' },
      'Main Card',
      'SUPERMART',
    ).transactions[0];
    expect(tx.description).toBe('Groceries');
  });

  it('item 9.11 — includes external_id set to the message id when useExternalId is on', () => {
    const tx = buildTransactionPayload(
      base,
      { name: 'Card purchase', direction: 'withdrawal', useExternalId: true },
      'Main Card',
      'SUPERMART',
    ).transactions[0];
    expect(tx.external_id).toBe('101');
  });

  it('omits external_id when useExternalId is off', () => {
    const tx = buildTransactionPayload(
      base,
      { name: 'Card purchase', direction: 'withdrawal' },
      'Main Card',
      'SUPERMART',
    ).transactions[0];
    expect(tx.external_id).toBeUndefined();
  });

  it('sets top-level error_if_duplicate_hash when the type opts in', () => {
    const result = buildTransactionPayload(
      base,
      { name: 'Card purchase', direction: 'withdrawal', errorIfDuplicateHash: true },
      'Main Card',
      'SUPERMART',
    );
    expect(result.error_if_duplicate_hash).toBe(true);
  });

  it('omits error_if_duplicate_hash (not false) when the type does not opt in', () => {
    const result = buildTransactionPayload(
      base,
      { name: 'Card purchase', direction: 'withdrawal' },
      'Main Card',
      'SUPERMART',
    );
    expect(result.error_if_duplicate_hash).toBeUndefined();
    expect('error_if_duplicate_hash' in result).toBe(false);
  });

  it('sets tx.notes to the trimmed customNote when present', () => {
    const tx = buildTransactionPayload(
      { ...base, customNote: '  had to split with a colleague  ' },
      { name: 'Card purchase', direction: 'withdrawal' },
      'Main Card',
      'SUPERMART',
    ).transactions[0];
    expect(tx.notes).toBe('had to split with a colleague');
  });

  it('omits tx.notes (not empty string) when customNote is absent, null, or blank', () => {
    for (const customNote of [undefined, null, '', '   ']) {
      const tx = buildTransactionPayload(
        { ...base, customNote },
        { name: 'Card purchase', direction: 'withdrawal' },
        'Main Card',
        'SUPERMART',
      ).transactions[0];
      expect(tx.notes).toBeUndefined();
      expect('notes' in tx).toBe(false);
    }
  });

  it('does not interpolate customNote through the description-template placeholder logic', () => {
    const tx = buildTransactionPayload(
      { ...base, customNote: 'literal {amount} text, not a placeholder' },
      { name: 'Card purchase', direction: 'withdrawal', descriptionTemplate: '{amount} {currency}' },
      'Main Card',
      'SUPERMART',
    ).transactions[0];
    expect(tx.notes).toBe('literal {amount} text, not a placeholder');
    expect(tx.description).toBe('42.500 JOD');
  });

  // HDD-TODO #229
  it('sets tx.category_name to the trimmed category when present', () => {
    const tx = buildTransactionPayload(
      { ...base, category: '  Groceries  ' },
      { name: 'Card purchase', direction: 'withdrawal' },
      'Main Card',
      'SUPERMART',
    ).transactions[0];
    expect(tx.category_name).toBe('Groceries');
  });

  it('omits tx.category_name when category is absent, null, or blank', () => {
    for (const category of [undefined, null, '', '   ']) {
      const tx = buildTransactionPayload(
        { ...base, category },
        { name: 'Card purchase', direction: 'withdrawal' },
        'Main Card',
        'SUPERMART',
      ).transactions[0];
      expect(tx.category_name).toBeUndefined();
      expect('category_name' in tx).toBe(false);
    }
  });

  it('sets tx.tags to the tags array when present', () => {
    const tx = buildTransactionPayload(
      { ...base, tags: ['expensive', 'reimbursable'] },
      { name: 'Card purchase', direction: 'withdrawal' },
      'Main Card',
      'SUPERMART',
    ).transactions[0];
    expect(tx.tags).toEqual(['expensive', 'reimbursable']);
  });

  it('omits tx.tags when tags is absent, null, or an empty array', () => {
    for (const tags of [undefined, null, []]) {
      const tx = buildTransactionPayload(
        { ...base, tags },
        { name: 'Card purchase', direction: 'withdrawal' },
        'Main Card',
        'SUPERMART',
      ).transactions[0];
      expect(tx.tags).toBeUndefined();
      expect('tags' in tx).toBe(false);
    }
  });
});

describe('normalizeExtractedDate — Arabic month names (HDD-TODO #155)', () => {
  it('parses a real Arabic-month date exactly', () => {
    expect(normalizeExtractedDate('25-تموز-2031')).toBe('2031-07-25');
  });

  it('parses every Levantine month name, including the two-word ones', () => {
    const cases: [string, string][] = [
      ['01-كانون الثاني-2031', '2031-01-01'],
      ['02-شباط-2031', '2031-02-02'],
      ['03-آذار-2031', '2031-03-03'],
      ['04-نيسان-2031', '2031-04-04'],
      ['05-أيار-2031', '2031-05-05'],
      ['06-حزيران-2031', '2031-06-06'],
      ['07-تموز-2031', '2031-07-07'],
      ['08-آب-2031', '2031-08-08'],
      ['09-أيلول-2031', '2031-09-09'],
      ['10-تشرين الأول-2031', '2031-10-10'],
      ['11-تشرين الثاني-2031', '2031-11-11'],
      ['12-كانون الأول-2031', '2031-12-12'],
    ];
    for (const [text, expected] of cases) {
      expect(normalizeExtractedDate(text)).toBe(expected);
    }
  });

  it('returns null for an unrecognized month name rather than throwing', () => {
    expect(normalizeExtractedDate('25-notamonth-2031')).toBeNull();
  });
});

describe('normalizeExtractedCurrency (HDD-TODO #154, currency overrides feature)', () => {
  // The 3 pre-existing hardcoded entries, now passed explicitly as the
  // overrides map instead of living in a module-level ARABIC_CURRENCY
  // constant — mirrors the 3 rows migration 0023 seeds into the real DB.
  const overrides = { 'دولار امريكي': 'USD', 'دولار أمريكي': 'USD', 'دينار أردني': 'JOD' };

  it('passes an already-ISO code through unchanged (uppercased), regardless of overrides', () => {
    expect(normalizeExtractedCurrency('JOD')).toBe('JOD');
    expect(normalizeExtractedCurrency('usd')).toBe('USD');
  });

  it('maps دولار امريكي (no hamza) to USD given the overrides map', () => {
    expect(normalizeExtractedCurrency('دولار امريكي', overrides)).toBe('USD');
  });

  it('maps دولار أمريكي (with hamza) to USD given the overrides map', () => {
    expect(normalizeExtractedCurrency('دولار أمريكي', overrides)).toBe('USD');
  });

  it('maps دينار أردني to JOD given the overrides map', () => {
    expect(normalizeExtractedCurrency('دينار أردني', overrides)).toBe('JOD');
  });

  it('returns null for null/undefined/empty input', () => {
    expect(normalizeExtractedCurrency(null)).toBeNull();
    expect(normalizeExtractedCurrency(undefined)).toBeNull();
    expect(normalizeExtractedCurrency('')).toBeNull();
  });

  it('returns null for an unrecognized non-ISO string rather than passing it through', () => {
    expect(normalizeExtractedCurrency('some unmapped currency name', overrides)).toBeNull();
  });

  it('returns null for a known Arabic currency name when the overrides param is omitted (defaults to {}) — no behavior regression for a caller with no DB access', () => {
    expect(normalizeExtractedCurrency('دينار أردني')).toBeNull();
  });
});

describe('updateTransaction (HDD-TODO #157)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('PUTs to /api/v1/transactions/{id} and returns the transaction id on success', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ data: { id: '3522' } }),
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await updateTransaction('http://firefly.lan', 'tok', '3522', { transactions: [] });

    expect(mockFetch).toHaveBeenCalledWith(
      'http://firefly.lan/api/v1/transactions/3522',
      expect.objectContaining({ method: 'PUT' }),
    );
    expect(result.transactionId).toBe('3522');
    expect(result.responseStatus).toBe(200);
  });

  it('throws FireflyPostError on a non-ok response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 422,
      text: async () => 'validation error',
    }));

    await expect(updateTransaction('http://firefly.lan', 'tok', '3522', { transactions: [] }))
      .rejects.toThrow(FireflyPostError);
  });

  it('throws FireflyPostError when the response has no transaction id', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ data: {} }),
    }));

    await expect(updateTransaction('http://firefly.lan', 'tok', '3522', { transactions: [] }))
      .rejects.toThrow(FireflyPostError);
  });
});

describe('deleteTransaction (HDD-TODO #157)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('DELETEs /api/v1/transactions/{id} and resolves on 204', async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true, status: 204 });
    vi.stubGlobal('fetch', mockFetch);

    await expect(deleteTransaction('http://firefly.lan', 'tok', '3522')).resolves.toBeUndefined();
    expect(mockFetch).toHaveBeenCalledWith(
      'http://firefly.lan/api/v1/transactions/3522',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('treats a 404 as success — the transaction is already gone either way', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404, text: async () => 'not found' }));

    await expect(deleteTransaction('http://firefly.lan', 'tok', '3522')).resolves.toBeUndefined();
  });

  it('throws FireflyPostError on a real failure (not 404)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, text: async () => 'server error' }));

    await expect(deleteTransaction('http://firefly.lan', 'tok', '3522')).rejects.toThrow(FireflyPostError);
  });
});

describe('normalizeFireflyUrl', () => {
  it('leaves a bare base URL unchanged', () => {
    expect(normalizeFireflyUrl('http://firefly.lan')).toBe('http://firefly.lan');
  });

  it('strips a trailing slash', () => {
    expect(normalizeFireflyUrl('http://firefly.lan/')).toBe('http://firefly.lan');
  });

  it('strips a full API path the user pasted by mistake', () => {
    expect(normalizeFireflyUrl('http://firefly.lan/api/v1/transactions')).toBe('http://firefly.lan');
  });

  it('strips a bare /api/v1 suffix', () => {
    expect(normalizeFireflyUrl('http://firefly.lan/api/v1')).toBe('http://firefly.lan');
    expect(normalizeFireflyUrl('http://firefly.lan/api/v1/')).toBe('http://firefly.lan');
  });

  it('trims surrounding whitespace', () => {
    expect(normalizeFireflyUrl('  http://firefly.lan  ')).toBe('http://firefly.lan');
  });

  it('preserves a non-root path that is not an API suffix', () => {
    expect(normalizeFireflyUrl('http://192.168.0.124:8080')).toBe('http://192.168.0.124:8080');
  });
});

describe('buildTransactionPayload — splits (HDD-TODO #330)', () => {
  const msg = {
    id: 7, smsTs: '2031-06-06T10:32:00+03:00', smsBody: 'sms',
    extractedAmount: '20.000', extractedCurrency: 'JOD', computedBaseAmount: null,
    customNote: 'note', category: 'Stale top-level', tags: ['stale'],
  };
  const type = { name: 'Card purchase', direction: 'withdrawal' as const, useExternalId: true };

  it('unsplit output is unchanged by an explicit splits: null (no group_title, no order)', () => {
    const a = buildTransactionPayload(msg, type, 'Main Card', 'SUPERMART');
    const b = buildTransactionPayload({ ...msg, splits: null }, type, 'Main Card', 'SUPERMART');
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(a.group_title).toBeUndefined();
    expect(a.transactions[0].order).toBeUndefined();
    expect(a.transactions[0].category_name).toBe('Stale top-level');
  });

  it('2-part split: shared fields copied, remainder exact, per-part category/tags, top-level ignored', () => {
    const p = buildTransactionPayload({ ...msg, splits: [
      { amount: '3.500', note: '', category: 'Sweets', tags: ['treat'] },
      { amount: null, note: '', category: 'Groceries', tags: [] },
    ] }, type, 'Main Card', 'SUPERMART');
    expect(p.group_title).toBe('Card purchase');
    expect(p.transactions).toHaveLength(2);
    const [a, b] = p.transactions;
    expect([a.amount, b.amount]).toEqual(['3.500', '16.500']);
    expect([a.order, b.order]).toEqual([0, 1]);
    expect(a.category_name).toBe('Sweets');
    expect(a.tags).toEqual(['treat']);
    expect(b.tags).toBeUndefined();
    for (const t of p.transactions) {
      expect(t).toMatchObject({
        type: 'withdrawal', date: '2031-06-06T10:32:00+03:00', source_name: 'Main Card',
        destination_name: 'SUPERMART', currency_code: 'JOD', external_id: '7', notes: 'note',
      });
      expect(t.transaction_journal_id).toBeUndefined();
    }
  });

  it('every split description and group_title equal the unsplit description (template incl. {sms})', () => {
    const t = { ...type, descriptionTemplate: '{to_account}: {sms}' };
    const m = { ...msg, extractedToAccount: 'SUPERMART', smsBody: 'Paid 20.000 JOD' };
    const unsplit = buildTransactionPayload(m, t, 'Main Card', 'SUPERMART').transactions[0].description;
    expect(unsplit).toBe('SUPERMART: Paid 20.000 JOD');
    const p = buildTransactionPayload({ ...m, splits: [
      { amount: '3.500', note: 'sweets', category: 'Sweets', tags: [] },
      { amount: null, note: '', category: 'Groceries', tags: [] },
    ] }, t, 'Main Card', 'SUPERMART');
    expect(p.group_title).toBe(unsplit);
    expect(p.transactions.map((x) => x.description)).toEqual([unsplit, unsplit]);
  });

  it('notes fallback: part note (trimmed) → customNote → none', () => {
    const parts = [
      { amount: '1', note: '  for the kids  ', category: null, tags: [] },
      { amount: '1', note: '   ', category: null, tags: [] },
      { amount: null, note: '', category: null, tags: [] },
    ];
    const withCustom = buildTransactionPayload({ ...msg, splits: parts }, type, 'Main Card', 'SUPERMART');
    expect(withCustom.transactions.map((x) => x.notes)).toEqual(['for the kids', 'note', 'note']);
    const noCustom = buildTransactionPayload({ ...msg, customNote: null, splits: parts }, type, 'Main Card', 'SUPERMART');
    expect(noCustom.transactions.map((x) => x.notes)).toEqual(['for the kids', undefined, undefined]);
  });

  it('3-part split: remainder at max decimal scale; blank category omitted', () => {
    const p = buildTransactionPayload({ ...msg, extractedAmount: '10', splits: [
      { amount: '3.333', note: '', category: null, tags: [] },
      { amount: '3.333', note: '', category: '  ', tags: [] },
      { amount: null, note: '', category: 'Rest', tags: [] },
    ] }, type, 'Main Card', 'SUPERMART');
    expect(p.transactions.map((t) => t.amount)).toEqual(['3.333', '3.333', '3.334']);
    expect(p.transactions[1].category_name).toBeUndefined();
  });

  it('throws on a split row that carries a converted base amount (foreign row past the edit-time gate)', () => {
    expect(() => buildTransactionPayload({ ...msg, computedBaseAmount: '14.100', splits: [
      { amount: '3.500', note: '', category: null, tags: [] },
      { amount: null, note: '', category: null, tags: [] },
    ] }, type, 'Main Card', 'SUPERMART')).toThrow(/foreign-currency/);
  });

  it('throws (never posts a zero/negative part) when the total was edited below the fixed parts', () => {
    expect(() => buildTransactionPayload({ ...msg, extractedAmount: '3.500', splits: [
      { amount: '3.500', note: '', category: null, tags: [] },
      { amount: null, note: '', category: null, tags: [] },
    ] }, type, 'Main Card', 'SUPERMART')).toThrow(/reaches or exceeds/);
  });
});

describe('withExplicitClears (HDD-TODO #331 — PUT only)', () => {
  const msg = {
    id: 7, smsTs: '2031-06-06T10:32:00+03:00', smsBody: 'sms',
    extractedAmount: '20.000', extractedCurrency: 'JOD', computedBaseAmount: null,
  };
  const type = { name: 'Card purchase', direction: 'withdrawal' as const };

  it('unsplit: empty tags/category/notes become explicit [] / "" / ""; set values untouched', () => {
    const empty = withExplicitClears(buildTransactionPayload({ ...msg, tags: [], category: '  ', customNote: '' }, type, 'A', 'B'));
    expect(empty.transactions[0]).toMatchObject({ tags: [], category_name: '', notes: '' });
    const set = withExplicitClears(buildTransactionPayload({ ...msg, tags: ['t'], category: 'C', customNote: 'n' }, type, 'A', 'B'));
    expect(set.transactions[0]).toMatchObject({ tags: ['t'], category_name: 'C', notes: 'n' });
  });

  it('split: applied per part', () => {
    const p = withExplicitClears(buildTransactionPayload({ ...msg, splits: [
      { amount: '1', note: 'x', category: 'Sweets', tags: ['a'] },
      { amount: null, note: '', category: null, tags: [] },
    ] }, type, 'A', 'B'));
    expect(p.transactions[0]).toMatchObject({ tags: ['a'], category_name: 'Sweets', notes: 'x' });
    expect(p.transactions[1]).toMatchObject({ tags: [], category_name: '', notes: '' });
  });

  it('the builder itself (POST shape) still omits empties', () => {
    const tx = buildTransactionPayload({ ...msg, tags: [], category: '', customNote: '' }, type, 'A', 'B').transactions[0];
    expect('tags' in tx || 'category_name' in tx || 'notes' in tx).toBe(false);
  });
});

describe('Firefly error messages carry Firefly\'s own text (HDD-TODO #359)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const reply = (status: number, body: string) =>
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status, statusText: 'X', text: async () => body }));
  const post = () => postTransaction('http://firefly.lan', 'tok', { transactions: [] });

  it('401 JSON: appends the message', async () => {
    reply(401, '{"message":"Unauthenticated.","exception":"AuthenticationException"}');
    await expect(post()).rejects.toMatchObject({ status: 401, message: 'Firefly POST failed (401): Unauthenticated.' });
  });

  it('422: appends message plus the errors object', async () => {
    reply(422, JSON.stringify({
      message: 'The given data was invalid.',
      errors: { 'transactions.0.destination_name': ['Bad name.', 'Too long.'], 'transactions.0.amount': ['Required.'] },
    }));
    await expect(post()).rejects.toMatchObject({
      message: 'Firefly POST failed (422): The given data was invalid. '
        + '(transactions.0.destination_name: Bad name. Too long.; transactions.0.amount: Required.)',
    });
  });

  it('non-JSON and empty bodies fall back to the status-only text', async () => {
    reply(502, '<html>Bad gateway</html>');
    await expect(post()).rejects.toMatchObject({ message: 'Firefly POST failed (502)' });
    reply(500, '');
    await expect(post()).rejects.toMatchObject({ message: 'Firefly POST failed (500)' });
  });

  it('truncates a very long detail', () => {
    const d = fireflyErrorDetail(JSON.stringify({ message: 'x'.repeat(1000) }));
    expect(d.length).toBe(300);
    expect(d.endsWith('…')).toBe(true);
  });

  it('network throw becomes "Firefly unreachable: <cause>" with status 0', async () => {
    const err = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(err));
    await expect(post()).rejects.toMatchObject({ status: 0, message: 'Firefly unreachable: ECONNREFUSED' });
    await expect(deleteTransaction('http://firefly.lan', 'tok', '1')).rejects.toBeInstanceOf(FireflyPostError);
    await expect(testConnection('http://firefly.lan', 'tok')).rejects.toMatchObject({
      status: 0, message: 'Firefly unreachable: ECONNREFUSED',
    });
    await expect(listAccounts('http://firefly.lan', 'tok')).rejects.toBeInstanceOf(FireflyConnectionError);
  });

  it('GET, DELETE, connection test and list calls append the message too', async () => {
    reply(401, '{"message":"Unauthenticated."}');
    await expect(deleteTransaction('http://firefly.lan', 'tok', '1')).rejects.toMatchObject({
      message: 'Firefly DELETE failed (401): Unauthenticated.',
    });
    await expect(testConnection('http://firefly.lan', 'tok')).rejects.toMatchObject({
      message: 'Firefly connection failed: 401 X: Unauthenticated.',
    });
    await expect(listAccounts('http://firefly.lan', 'tok')).rejects.toMatchObject({
      message: 'Firefly account list failed: 401 X: Unauthenticated.',
    });
  });

  it('fireflyStatusHeader reports the status for Firefly errors only', () => {
    expect(fireflyStatusHeader(new FireflyPostError(401, 'm'))).toEqual({ 'X-Firefly-Status': '401' });
    expect(fireflyStatusHeader(new FireflyConnectionError(0, 'm'))).toEqual({ 'X-Firefly-Status': '0' });
    expect(fireflyStatusHeader(new Error('x'))).toEqual({});
  });
});
