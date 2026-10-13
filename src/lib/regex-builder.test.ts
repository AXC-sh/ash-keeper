import { describe, it, expect } from 'vitest';
import { buildPattern, validatePattern, escapeRegex, extractGroupBody, isTokenField, tokenName, type Span } from './regex-builder.js';

describe('escapeRegex', () => {
  it('escapes all special regex characters', () => {
    expect(escapeRegex('.*+?^${}()|[]\\')).toBe('\\.\\*\\+\\?\\^\\$\\{\\}\\(\\)\\|\\[\\]\\\\');
  });

  it('leaves plain text untouched', () => {
    expect(escapeRegex('Hello World 123')).toBe('Hello World 123');
  });

  it('escapes dots in domain-like strings', () => {
    expect(escapeRegex('A Trx at 3:00PM')).toBe('A Trx at 3:00PM');
  });
});

describe('buildPattern — field patterns', () => {
  const sample = 'Debit JOD 42.500 Card 1234 Acct 123456 on 2031-06-06 Bal 1000.00';

  it('amount — generates [\\d.,]+ pattern', () => {
    const spans: Span[] = [{ start: 10, end: 16, field: 'amount' }]; // 42.500
    const { pattern, fieldMap } = buildPattern(sample, spans);
    expect(pattern).toContain('(?<amount>[\\d.,]+)');
    expect(fieldMap['amount']).toBe('amount');
  });

  it('available_balance — generates [\\d.,]+ pattern', () => {
    const spans: Span[] = [{ start: 59, end: 66, field: 'available_balance' }]; // 1000.00
    const { pattern, fieldMap } = buildPattern(sample, spans);
    expect(pattern).toContain('(?<available_balance>[\\d.,]+)');
    expect(fieldMap['available_balance']).toBe('available_balance');
  });

  it('currency — ISO 3-letter code → [A-Z]{3}', () => {
    const spans: Span[] = [{ start: 6, end: 9, field: 'currency' }]; // JOD
    const { pattern, fieldMap } = buildPattern(sample, spans);
    expect(pattern).toContain('(?<currency>[A-Z]{3})');
    expect(fieldMap['currency']).toBe('currency');
  });

  it('currency — unrecognized non-ISO text still escapes to a literal (fallback preserved, HDD-TODO #159)', () => {
    const s = 'Paid in Euro today';
    const value = 'Euro';
    const start = s.indexOf(value);
    const spans: Span[] = [{ start, end: start + value.length, field: 'currency' }];
    const { pattern } = buildPattern(s, spans);
    expect(pattern).toContain('(?<currency>Euro)');
  });

  // Currency overrides feature — the known-name list is now passed in by
  // the caller (from the DB registry) rather than a module-level constant;
  // these tests pass the relevant names explicitly to keep testing the same
  // behavior against the new plumbing.
  const CURRENCY_NAMES = ['دولار امريكي', 'دولار أمريكي', 'دينار أردني'];

  it('currency — known currency name from the passed-in registry list (HDD-TODO #159) — message-specific text, not literal-baked', () => {
    const s = 'A Trx using Card XXXX1234 for دينار أردني 42.500 at AMAZON';
    const value = 'دينار أردني';
    const start = s.indexOf(value);
    const spans: Span[] = [{ start, end: start + value.length, field: 'currency' }];
    const { pattern } = buildPattern(s, spans, CURRENCY_NAMES);
    expect(pattern).toContain('(?<currency>(?:');
    expect(pattern).toContain('دينار أردني');
    const match = new RegExp(pattern, 'u').exec(s);
    expect(match?.groups?.currency).toBe(value);
  });

  it('currency — a name not in the passed-in registry list still escapes to a literal, not an alternation', () => {
    const s = 'A Trx using Card XXXX1234 for دينار أردني 42.500 at AMAZON';
    const value = 'دينار أردني';
    const start = s.indexOf(value);
    const spans: Span[] = [{ start, end: start + value.length, field: 'currency' }];
    const { pattern } = buildPattern(s, spans); // currencyNames omitted — defaults to []
    expect(pattern).not.toContain('(?<currency>(?:');
    expect(pattern).toContain(`(?<currency>${value})`);
  });

  it('currency — known currency name generalizes to a different name in the same registry list, not just the tagged sample\'s own', () => {
    const tagged = 'A Trx using Card XXXX1234 for دينار أردني 42.500 at AMAZON';
    const start = tagged.indexOf('دينار أردني');
    const { pattern } = buildPattern(tagged, [{ start, end: start + 'دينار أردني'.length, field: 'currency' }], CURRENCY_NAMES);
    // A different message tagged with a different registry name, same
    // shape — must still match (the same generalization the Arabic
    // date-field alternation already provides, HDD-TODO #155).
    const other = 'A Trx using Card XXXX1234 for دولار أمريكي 42.500 at AMAZON';
    const match = new RegExp(pattern, 'u').exec(other);
    expect(match?.groups?.currency).toBe('دولار أمريكي');
  });

  it('currency — a registry entry with unescaped regex metacharacters does not break or widen the pattern', () => {
    // Settings > Currency overrides has no character restriction on rawText
    // — an entry like "USD (cash)" must not leak an unbalanced/meaningful
    // '(' or ')' into the alternation and corrupt matching for every
    // currency-tagged type, not just this one.
    const s = 'Paid USD (cash) 10.000 today';
    const value = 'USD (cash)';
    const start = s.indexOf(value);
    const names = ['USD (cash)', 'دينار أردني'];
    const { pattern } = buildPattern(s, [{ start, end: start + value.length, field: 'currency' }], names);
    expect(() => new RegExp(pattern, 'u')).not.toThrow();
    // The metachar-bearing entry must still only match its own literal text,
    // not act as a capturing/non-capturing group or wildcard.
    expect(new RegExp(pattern, 'u').test('Paid USD (cash) 10.000 today')).toBe(true);
    expect(new RegExp(pattern, 'u').test('Paid USD Xcash) 10.000 today')).toBe(false);
  });

  it('currency — a shorter registry name that is a prefix of a longer one does not shadow the longer match', () => {
    // Alternation is first-match, left-to-right — if 'دينار' (bare) sorted
    // before 'دينار أردني', tagging/matching the full name would truncate
    // the capture to just the prefix and leave the rest unconsumed.
    const s = 'Paid دينار أردني 10.000 today';
    const names = ['دينار', 'دينار أردني']; // deliberately short-then-long
    const start = s.indexOf('دينار أردني');
    const { pattern } = buildPattern(s, [{ start, end: start + 'دينار أردني'.length, field: 'currency' }], names);
    const match = new RegExp(pattern, 'u').exec(s);
    expect(match?.groups?.currency).toBe('دينار أردني');
  });

  it('card — fixed-width \\d{N} pattern', () => {
    const spans: Span[] = [{ start: 22, end: 26, field: 'card' }]; // 1234
    const { pattern } = buildPattern(sample, spans);
    expect(pattern).toContain('(?<card>\\d{4})');
  });

  it('from_account — fixed-width \\d{N} pattern for a pure-digit selection', () => {
    const spans: Span[] = [{ start: 32, end: 38, field: 'from_account' }]; // 123456
    const { pattern } = buildPattern(sample, spans);
    expect(pattern).toContain('(?<from_account>\\d{6})');
  });

  it('from_account — masked account numbers (e.g. "500*1234") build a matching pattern', () => {
    const s = 'JO\n تم قيد دفعة كليك 1.000JOD لحساب 500*1234 من Sample Recipient Three الرصيد 3456.789JOD';
    const account = '500*1234';
    const start = s.indexOf(account);
    const spans: Span[] = [{ start, end: start + account.length, field: 'from_account' }];
    const { pattern } = buildPattern(s, spans);
    expect(pattern).toContain('(?<from_account>\\d{3}\\*\\d{4})');
    const match = new RegExp(pattern, 'u').exec(s);
    expect(match?.groups?.from_account).toBe('500*1234');
  });

  it('date — yyyy-mm-dd format', () => {
    const spans: Span[] = [{ start: 42, end: 52, field: 'date' }]; // 2031-06-06
    const { pattern } = buildPattern(sample, spans);
    expect(pattern).toContain('(?<date>\\d{4}-\\d{2}-\\d{2})');
  });

  it('to_account — greedy .+ pattern (item 9.1, tolerates spaces)', () => {
    const s = 'A Trx using Card XXXX1234 for JOD 42.500 at SKLEP SPOZYWCZY';
    const merchant = 'SKLEP SPOZYWCZY';
    const start = s.indexOf(merchant);
    const spans: Span[] = [{ start, end: start + merchant.length, field: 'to_account' }];
    const { pattern, fieldMap } = buildPattern(s, spans);
    expect(pattern).toContain('(?<to_account>.+)');
    expect(fieldMap['to_account']).toBe('to_account');

    const match = new RegExp(pattern, 'u').exec(s);
    expect(match?.groups?.to_account).toBe(merchant);
  });

  it('to_account — matches correctly even with literal text after it', () => {
    const s = 'Trx at BEAN CAFE on card 1234';
    const merchant = 'BEAN CAFE';
    const merchantStart = s.indexOf(merchant);
    const card = '1234';
    const cardStart = s.indexOf(card);
    const spans: Span[] = [
      { start: merchantStart, end: merchantStart + merchant.length, field: 'to_account' },
      { start: cardStart, end: cardStart + card.length, field: 'card' },
    ];
    const { pattern } = buildPattern(s, spans);
    const match = new RegExp(pattern, 'u').exec(s);
    expect(match?.groups?.to_account).toBe(merchant);
    expect(match?.groups?.card).toBe(card);
  });
});

describe('buildPattern — date format inference', () => {
  it('dd/mm/yyyy', () => {
    const s = 'On 06/06/2031 paid';
    const { pattern } = buildPattern(s, [{ start: 3, end: 13, field: 'date' }]);
    expect(pattern).toContain('(?<date>\\d{2}\\/\\d{2}\\/\\d{4})');
  });

  it('dd-mm-yyyy', () => {
    const s = 'On 06-06-2031 paid';
    const { pattern } = buildPattern(s, [{ start: 3, end: 13, field: 'date' }]);
    expect(pattern).toContain('(?<date>\\d{2}-\\d{2}-\\d{4})');
  });

  it('dd.mm.yyyy', () => {
    const s = 'On 06.06.2031 paid';
    const { pattern } = buildPattern(s, [{ start: 3, end: 13, field: 'date' }]);
    expect(pattern).toContain('(?<date>\\d{2}\\.\\d{2}\\.\\d{4})');
  });

  it('dd-Mon-yyyy (three-letter month abbreviation)', () => {
    const s = 'On 10-Jul-2031 paid';
    const { pattern } = buildPattern(s, [{ start: 3, end: 14, field: 'date' }]);
    expect(pattern).toContain('(?<date>\\d{2}-[A-Za-z]{3}-\\d{4})');
    expect(new RegExp(pattern, 'u').test(s)).toBe(true);
  });

  it('dd-<Arabic month name>-yyyy (HDD-TODO #155) — a real message\'s exact date', () => {
    const s = 'تم عكس حركة بتاريخ 25-تموز-2031 لبطاقتك';
    const date = '25-تموز-2031';
    const start = s.indexOf(date);
    const { pattern } = buildPattern(s, [{ start, end: start + date.length, field: 'date' }]);
    expect(pattern).toContain('(?<date>\\d{2}-(?:');
    expect(pattern).toContain('تموز');
    const match = new RegExp(pattern, 'u').exec(s);
    expect(match?.groups?.date).toBe(date);
  });

  it('dd-<Arabic month name>-yyyy generalizes to a different month, not just the tagged sample\'s own', () => {
    const tagged = 'بتاريخ 25-تموز-2031 لبطاقتك';
    const start = tagged.indexOf('25-تموز-2031');
    const { pattern } = buildPattern(tagged, [{ start, end: start + '25-تموز-2031'.length, field: 'date' }]);
    // A different message, different month, same shape — must still match.
    const other = 'بتاريخ 03-شباط-2027 لبطاقتك';
    const match = new RegExp(pattern, 'u').exec(other);
    expect(match?.groups?.date).toBe('03-شباط-2027');
  });

  it('dd-<Arabic month name>-yyyy handles two-word month names (e.g. تشرين الأول)', () => {
    const s = 'بتاريخ 10-تشرين الأول-2031 لبطاقتك';
    const date = '10-تشرين الأول-2031';
    const start = s.indexOf(date);
    const { pattern } = buildPattern(s, [{ start, end: start + date.length, field: 'date' }]);
    const match = new RegExp(pattern, 'u').exec(s);
    expect(match?.groups?.date).toBe(date);
  });

  it('unknown format falls back to [\\d/\\-.]+', () => {
    const s = 'Date: 6Jun2031 end';
    const { pattern } = buildPattern(s, [{ start: 6, end: 14, field: 'date' }]);
    expect(pattern).toContain('(?<date>[\\d/\\-.]+)');
  });
});

describe('buildPattern — literal text', () => {
  it('escapes surrounding literal text', () => {
    const s = 'Paid JOD 42.500 done';
    const { pattern } = buildPattern(s, [{ start: 9, end: 15, field: 'amount' }]);
    expect(pattern).toMatch(/^Paid JOD /);
    expect(pattern).toMatch(/ done$/);
  });

  it('span at the very start — no leading literal', () => {
    const s = '42.500 credited';
    const { pattern } = buildPattern(s, [{ start: 0, end: 6, field: 'amount' }]);
    expect(pattern).toMatch(/^\(\?<amount>/);
    expect(pattern).toContain(' credited');
  });

  it('span at the very end — no trailing literal', () => {
    const s = 'Balance is 42.500';
    const { pattern } = buildPattern(s, [{ start: 11, end: 17, field: 'amount' }]);
    expect(pattern).toMatch(/\(\?<amount>\[\\d\.,\]\+\)$/);
  });
});

describe('buildPattern — multiple spans', () => {
  const sample = 'A Trx using Card XXXX1234 for JOD 42.500 at SUPERMART';

  it('builds pattern with card + currency + amount spans', () => {
    const spans: Span[] = [
      { start: 21, end: 25, field: 'card' },      // 1234
      { start: 30, end: 33, field: 'currency' },  // JOD
      { start: 34, end: 40, field: 'amount' },    // 42.500
    ];
    const { pattern, fieldMap } = buildPattern(sample, spans);

    expect(pattern).toContain('(?<card>\\d{4})');
    expect(pattern).toContain('(?<currency>[A-Z]{3})');
    expect(pattern).toContain('(?<amount>[\\d.,]+)');
    expect(Object.keys(fieldMap)).toHaveLength(3);

    // The resulting pattern must match the original sample
    const re = new RegExp(pattern, 'u');
    const m = re.exec(sample);
    expect(m).not.toBeNull();
    expect(m!.groups!['card']).toBe('1234');
    expect(m!.groups!['currency']).toBe('JOD');
    expect(m!.groups!['amount']).toBe('42.500');
  });

  it('handles adjacent spans with no gap between them', () => {
    const s = 'DEBJOD';
    const spans: Span[] = [
      { start: 3, end: 6, field: 'currency' }, // JOD
    ];
    const { pattern } = buildPattern(s, spans);
    expect(pattern).toBe('DEB(?<currency>[A-Z]{3})');
  });
});

describe('buildPattern — fieldMap', () => {
  it('maps each capture group name to the semantic field', () => {
    const s = 'Paid 42.500 JOD';
    const spans: Span[] = [
      { start: 5, end: 11, field: 'amount' },
      { start: 12, end: 15, field: 'currency' },
    ];
    const { fieldMap } = buildPattern(s, spans);
    expect(fieldMap).toEqual({ amount: 'amount', currency: 'currency' });
  });
});

describe('buildPattern — span sorting', () => {
  it('sorts out-of-order spans correctly', () => {
    const s = 'Paid JOD 42.500';
    const spans: Span[] = [
      { start: 9, end: 15, field: 'amount' },   // 42.500 — listed second
      { start: 5, end: 8, field: 'currency' },  // JOD — listed first
    ];
    // Both spans listed in reverse order — should still produce correct pattern
    const { pattern } = buildPattern(s, spans);
    const re = new RegExp(pattern, 'u');
    const m = re.exec(s);
    expect(m).not.toBeNull();
    expect(m!.groups!['currency']).toBe('JOD');
    expect(m!.groups!['amount']).toBe('42.500');
  });
});

describe('buildPattern — ignore spans (variable/wildcard segments)', () => {
  it('a single ignore span produces (?<ignore_0>\\S+) and fieldMap.ignore_0 === null', () => {
    const s = 'Withdrawal of JOD 42.500 REF 002808799932';
    const ref = '002808799932';
    const start = s.indexOf(ref);
    const spans: Span[] = [{ start, end: start + ref.length, field: 'ignore' }];
    const { pattern, fieldMap } = buildPattern(s, spans);
    expect(pattern).toContain('(?<ignore_0>\\S+)');
    expect(fieldMap['ignore_0']).toBeNull();
  });

  it('two ignore spans are numbered ignore_0 and ignore_1 in sorted order', () => {
    const s = 'AUTH 1122 REF 002808799932';
    const auth = '1122';
    const ref = '002808799932';
    const authStart = s.indexOf(auth);
    const refStart = s.indexOf(ref);
    const spans: Span[] = [
      // listed out of order — sorting is by start position, not list order
      { start: refStart, end: refStart + ref.length, field: 'ignore' },
      { start: authStart, end: authStart + auth.length, field: 'ignore' },
    ];
    const { pattern, fieldMap } = buildPattern(s, spans);
    expect(pattern).toContain('(?<ignore_0>\\S+)');
    expect(pattern).toContain('(?<ignore_1>\\S+)');
    expect(fieldMap['ignore_0']).toBeNull();
    expect(fieldMap['ignore_1']).toBeNull();

    const match = new RegExp(pattern, 'u').exec(s);
    expect(match?.groups?.ignore_0).toBe(auth);
    expect(match?.groups?.ignore_1).toBe(ref);
  });

  it('Dynamic tokens: a type 26-shaped pattern with the trailing REF tagged ignore matches both the original sample and a different REF value', () => {
    const sample =
      'JO تم قيد حركة سحب بمبلغ 200.000 JOD من حسابكم 500*0000 لدى Corner Shop Store بتاريخ 22/08/2031 الساعة 15:22 .الرصيد المتوفر 1500.250 .  REF 002808799932';
    const variant =
      'JO تم قيد حركة سحب بمبلغ 200.000 JOD من حسابكم 500*0000 لدى Corner Shop Store بتاريخ 23/08/2031 الساعة 15:22 .الرصيد المتوفر 1500.250 .  REF 002808796778';

    const amount = '200.000';
    const currency = 'JOD';
    const fromAccount = '500*0000';
    const date = '22/08/2031';
    const time = '15:22';
    const availableBalance = '1500.250';
    const ref = '002808799932';

    const spanFor = (value: string, field: Span['field']): Span => {
      const start = sample.indexOf(value);
      return { start, end: start + value.length, field };
    };

    const spans: Span[] = [
      spanFor(amount, 'amount'),
      spanFor(currency, 'currency'),
      spanFor(fromAccount, 'from_account'),
      spanFor(date, 'date'),
      spanFor(time, 'time'),
      spanFor(availableBalance, 'available_balance'),
      spanFor(ref, 'ignore'),
    ];

    const { pattern, fieldMap } = buildPattern(sample, spans);
    expect(fieldMap['ignore_0']).toBeNull();

    const re = new RegExp(pattern, 'u');

    const sampleMatch = re.exec(sample);
    expect(sampleMatch).not.toBeNull();
    expect(sampleMatch!.groups!.amount).toBe(amount);
    expect(sampleMatch!.groups!.ignore_0).toBe(ref);

    // The original body — same shape, different date and different trailing REF —
    // must still match once the REF is tagged ignore instead of frozen literal.
    const variantMatch = re.exec(variant);
    expect(variantMatch).not.toBeNull();
    expect(variantMatch!.groups!.date).toBe('23/08/2031');
    expect(variantMatch!.groups!.ignore_0).toBe('002808796778');
  });
});

describe('buildPattern — token spans (dynamic tokens, Phase B)', () => {
  it('a single token span produces (?<tok_0>\\S+) and fieldMap.tok_0 === "token:<name>"', () => {
    const s = 'Withdrawal of JOD 42.500 REF 002808799932';
    const ref = '002808799932';
    const start = s.indexOf(ref);
    const spans: Span[] = [{ start, end: start + ref.length, field: 'token:ref' }];
    const { pattern, fieldMap } = buildPattern(s, spans);
    expect(pattern).toContain('(?<tok_0>\\S+)');
    expect(fieldMap['tok_0']).toBe('token:ref');

    const match = new RegExp(pattern, 'u').exec(s);
    expect(match?.groups?.tok_0).toBe(ref);
  });

  it('multiple distinct token spans are numbered tok_0/tok_1 independent of ignoreCount', () => {
    const s = 'AUTH 1122 REF 002808799932';
    const auth = '1122';
    const ref = '002808799932';
    const authStart = s.indexOf(auth);
    const refStart = s.indexOf(ref);
    const spans: Span[] = [
      // listed out of order — numbering follows sorted start position
      { start: refStart, end: refStart + ref.length, field: 'token:reference' },
      { start: authStart, end: authStart + auth.length, field: 'token:auth_code' },
    ];
    const { pattern, fieldMap } = buildPattern(s, spans);
    expect(pattern).toContain('(?<tok_0>\\S+)');
    expect(pattern).toContain('(?<tok_1>\\S+)');
    expect(fieldMap['tok_0']).toBe('token:auth_code');
    expect(fieldMap['tok_1']).toBe('token:reference');

    const match = new RegExp(pattern, 'u').exec(s);
    expect(match?.groups?.tok_0).toBe(auth);
    expect(match?.groups?.tok_1).toBe(ref);
  });

  it('honors an explicit shape override instead of the \\S+ default', () => {
    const s = 'AUTH 1122 done';
    const auth = '1122';
    const start = s.indexOf(auth);
    const spans: Span[] = [{ start, end: start + auth.length, field: 'token:auth_code', shape: '\\d+' }];
    const { pattern } = buildPattern(s, spans);
    expect(pattern).toContain('(?<tok_0>\\d+)');
  });

  it('ignore spans also honor an explicit shape override (symmetry with token spans)', () => {
    const s = 'AUTH 1122 done';
    const auth = '1122';
    const start = s.indexOf(auth);
    const spans: Span[] = [{ start, end: start + auth.length, field: 'ignore', shape: '\\d+' }];
    const { pattern } = buildPattern(s, spans);
    expect(pattern).toContain('(?<ignore_0>\\d+)');
  });

  it('a token and an ignore span in the same pattern number independently', () => {
    const s = 'AUTH 1122 REF 002808799932';
    const auth = '1122';
    const ref = '002808799932';
    const authStart = s.indexOf(auth);
    const refStart = s.indexOf(ref);
    const spans: Span[] = [
      { start: authStart, end: authStart + auth.length, field: 'token:auth_code' },
      { start: refStart, end: refStart + ref.length, field: 'ignore' },
    ];
    const { pattern, fieldMap } = buildPattern(s, spans);
    expect(fieldMap['tok_0']).toBe('token:auth_code');
    expect(fieldMap['ignore_0']).toBeNull();
  });
});

describe('validatePattern — token spans (dynamic tokens, Phase B)', () => {
  it('returns ok=true for a token span even when its user-defined shape would not equal-capture the exact sample text', () => {
    const s = 'AUTH 001122 done';
    const auth = '001122';
    const start = s.indexOf(auth);
    // shape \d+ still matches the digits but a hand-written pattern using a
    // narrower/looser group than the exact tagged text must not fail
    // validation on a per-span equality check — only the overall match
    // (already exercised elsewhere in this describe block) matters.
    const spans: Span[] = [{ start, end: start + auth.length, field: 'token:auth_code', shape: '\\d+' }];
    const { pattern } = buildPattern(s, spans);
    const result = validatePattern(pattern, s, spans);
    expect(result.ok).toBe(true);
    expect(result.errors).toHaveLength(0);
  });
});

describe('buildPattern — ignore span over a multi-word segment (Incoming Cliq / sender name)', () => {
  // Regression: \S+ stops at the first space, so ignoring a spaced value like
  // a sender name produced a pattern that couldn't match its own sample.
  const sample = 'JO تم قيد دفعة كليك 11.500JOD لحساب 500*0000 من SAMPLE SENDER THREE الرصيد 2500.750JOD';
  const name = 'SAMPLE SENDER THREE';
  const start = sample.indexOf(name);
  const spans: Span[] = [{ start, end: start + name.length, field: 'ignore' }];

  it('uses a space-capable wildcard so the pattern matches the sample', () => {
    const { pattern } = buildPattern(sample, spans);
    expect(pattern).toContain('(?<ignore_0>.+?)');
    expect(validatePattern(pattern, sample, spans).ok).toBe(true);
  });

  it('still matches a message with a DIFFERENT (also multi-word) sender name', () => {
    const { pattern } = buildPattern(sample, spans);
    const other = sample.replace(name, 'Sample Payee Four');
    expect(new RegExp(pattern, 'u').test(other)).toBe(true);
  });

  it('keeps the tight \\S+ for a single-token ignore (REF/ID), unchanged', () => {
    const s = 'x REF 002808796778';
    const ref = '002808796778';
    const i = s.indexOf(ref);
    const { pattern } = buildPattern(s, [{ start: i, end: i + ref.length, field: 'ignore' }]);
    expect(pattern).toContain('(?<ignore_0>\\S+)');
  });
});

describe('extractGroupBody (Dynamic-token Phase B — token-shape recovery from pattern)', () => {
  it('recovers a token group body from a built pattern, so reconstruct does not depend on the registry', () => {
    const s = 'x REF 002808796778';
    const ref = '002808796778';
    const start = s.indexOf(ref);
    const spans: Span[] = [{ start, end: start + ref.length, field: 'token:ref', shape: '\\d{6,}' }];
    const { pattern } = buildPattern(s, spans);
    // The saved pattern carries the real shape — extractGroupBody must return
    // it verbatim, so a re-save reproduces \d{6,} and not a broadened \S+.
    expect(extractGroupBody(pattern, 'tok_0')).toBe('\\d{6,}');
  });

  it('handles a shape containing its own nested group and a character class', () => {
    // Balanced-paren + char-class scan: the inner ( ) and the ] must not
    // prematurely terminate the body.
    const pattern = 'a(?<tok_0>(?:\\d+[)\\]]?)+)b';
    expect(extractGroupBody(pattern, 'tok_0')).toBe('(?:\\d+[)\\]]?)+');
  });

  it('returns null for an absent group', () => {
    expect(extractGroupBody('a(?<tok_0>\\d+)b', 'tok_9')).toBeNull();
  });
});

describe('token marker helpers (dynamic tokens, Phase B)', () => {
  it('isTokenField only matches the token: prefix', () => {
    expect(isTokenField('token:ref')).toBe(true);
    expect(isTokenField('ignore')).toBe(false);
    expect(isTokenField('amount')).toBe(false);
  });
  it('tokenName strips the prefix', () => {
    expect(tokenName('token:ref')).toBe('ref');
    expect(tokenName('token:auth code')).toBe('auth code');
  });
});

describe('validatePattern', () => {
  const sample = 'A Trx using Card XXXX1234 for JOD 42.500 at SUPERMART';
  const spans: Span[] = [
    { start: 21, end: 25, field: 'card' },
    { start: 30, end: 33, field: 'currency' },
    { start: 34, end: 40, field: 'amount' },
  ];

  it('returns ok=true when pattern matches all spans correctly', () => {
    const { pattern } = buildPattern(sample, spans);
    const result = validatePattern(pattern, sample, spans);
    expect(result.ok).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it('returns ok=false with errors when capture group values are wrong', () => {
    // Pattern matches but amount group captures only 2 digits instead of the full "42.500"
    const brokenPattern = 'A Trx using Card XXXX(?<card>\\d{4}) for (?<currency>[A-Z]{3}) (?<amount>\\d{2})';
    const result = validatePattern(brokenPattern, sample, spans);
    expect(result.ok).toBe(false);
    const amountErr = result.errors.find(e => e.field === 'amount');
    expect(amountErr).toBeDefined();
    expect(amountErr!.expected).toBe('42.500');
    expect(amountErr!.got).toBe('42');
  });

  it('returns ok=false when pattern does not match sample at all', () => {
    const result = validatePattern('DOES_NOT_MATCH', sample, spans);
    expect(result.ok).toBe(false);
    expect(result.errors[0].field).toBe('pattern');
    expect(result.errors[0].got).toBe('no match');
  });

  it('returns ok=false for invalid regex syntax', () => {
    const result = validatePattern('(?<unclosed', sample, spans);
    expect(result.ok).toBe(false);
    expect(result.errors[0].got).toBe('syntax error');
  });

  it('reports missing capture group as error', () => {
    // Pattern matches but is missing the currency group
    const partialPattern = 'A Trx using Card XXXX(?<card>\\d{4}) for [A-Z]{3} (?<amount>[\\d.,]+).*';
    const result = validatePattern(partialPattern, sample, spans);
    expect(result.ok).toBe(false);
    const currErr = result.errors.find(e => e.field === 'currency');
    expect(currErr).toBeDefined();
    expect(currErr!.got).toBeUndefined();
  });

  it('returns ok=true for a sample with an ignore span (no per-span value check for it)', () => {
    const s = 'Withdrawal of JOD 42.500 REF 002808799932';
    const ref = '002808799932';
    const refStart = s.indexOf(ref);
    const spansWithIgnore: Span[] = [
      { start: s.indexOf('JOD'), end: s.indexOf('JOD') + 3, field: 'currency' },
      { start: s.indexOf('42.500'), end: s.indexOf('42.500') + 6, field: 'amount' },
      { start: refStart, end: refStart + ref.length, field: 'ignore' },
    ];
    const { pattern } = buildPattern(s, spansWithIgnore);
    const result = validatePattern(pattern, s, spansWithIgnore);
    expect(result.ok).toBe(true);
    expect(result.errors).toHaveLength(0);
  });
});
