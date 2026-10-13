import { describe, it, expect } from 'vitest';
import { classify, diagnosePattern, parsePatternSegments, projectFields, projectTokens, type MessageTypeRow } from './classify.js';
import { buildPattern, type Span } from './regex-builder.js';

// HDD-TODO #176 — structurally-real Cliq (message type 12, bank example-bank)
// samples this session's manual debugging turned up, with the recipient
// name/account/amount/balance replaced by placeholders (privacy
// pass) — the shape that matters for these tests is unchanged: messages
// 148/153 always have "JO" followed by TWO SPACES then "تم" (real webhook
// SMS never sends a literal newline — HDD-TODO #72/#127).
const CLIQ_SMS_153 =
  'JO  تم قيد دفعة كليك بمبلغ 100.000JOD من حساب 500*1234 إلى SAMPLE RECIPIENT ONE الرصيد 1234.567JOD';
const CLIQ_SMS_148 =
  'JO  تم قيد دفعة كليك بمبلغ 5.500JOD من حساب 500*1234 إلى Sample Recipient Two الرصيد 2345.678JOD';

// Current (fixed) pattern for message type 12, re-fetched from the live DB
// for this task rather than reused from an older, already-broken copy.
const CLIQ_PATTERN_CURRENT =
  'JO  تم قيد دفعة كليك بمبلغ (?<amount>[\\d.,]+)(?<currency>[A-Z]{3}) من حساب (?<from_account>\\d{3}\\*\\d{4}) إلى (?<to_account>.+) الرصيد (?<available_balance>[\\d.,]+)JOD';

// The broken pattern before the owner's manual fix — literal "\n " (newline
// + space) instead of the two literal spaces real device SMS actually
// collapses \r\n/\n down to.
const CLIQ_PATTERN_NEWLINE_BUG =
  'JO\n تم قيد دفعة كليك بمبلغ (?<amount>[\\d.,]+)(?<currency>[A-Z]{3}) من حساب (?<from_account>\\d{3}\\*\\d{4}) إلى (?<to_account>.+) الرصيد (?<available_balance>[\\d.,]+)JOD';

// The second bug: after fixing the double-space, the available_balance
// capture group got hardcoded into a real message's own sample balance
// (2345.678) instead of staying a real capture group.
const CLIQ_PATTERN_HARDCODED_BALANCE =
  'JO  تم قيد دفعة كليك بمبلغ (?<amount>[\\d.,]+)(?<currency>[A-Z]{3}) من حساب (?<from_account>\\d{3}\\*\\d{4}) إلى (?<to_account>.+) الرصيد 5785\\.636JOD';

describe('diagnosePattern', () => {
  it('(a) real matched Cliq case — current fixed pattern against a real Cliq message', () => {
    const result = diagnosePattern(CLIQ_PATTERN_CURRENT, CLIQ_SMS_153);
    expect(result.matched).toBe(true);
    expect(result.groups).toEqual({
      amount: '100.000',
      currency: 'JOD',
      from_account: '500*1234',
      to_account: 'SAMPLE RECIPIENT ONE',
      available_balance: '1234.567',
    });
    expect(result.failure).toBeUndefined();
  });

  it('(b) real \\n-vs-double-space unmatched case — fails right after the JO literal', () => {
    const result = diagnosePattern(CLIQ_PATTERN_NEWLINE_BUG, CLIQ_SMS_148);
    expect(result.matched).toBe(false);
    expect(result.groups).toBeUndefined();
    // The very first segment (literal "JO\n تم قيد دفعة كليك بمبلغ ") already
    // fails to appear anywhere in the sms — real device SMS never sends the
    // literal newline this pattern requires.
    expect(result.failure).toEqual({
      segmentIndex: 0,
      segmentKind: 'literal',
      segmentLabel: 'JO\n تم قيد دفعة كليك بمبلغ ',
      matchedPrefix: '',
    });
  });

  it('(c) real hardcoded-literal-balance unmatched case — fails on the trailing literal, not a group', () => {
    const result = diagnosePattern(CLIQ_PATTERN_HARDCODED_BALANCE, CLIQ_SMS_153);
    expect(result.matched).toBe(false);
    expect(result.failure).toBeDefined();
    expect(result.failure?.segmentKind).toBe('literal');
    // The failing segment is the trailing literal that hardcodes one
    // sample's own balance (2345.678) instead of a real capture group — a
    // different message's real balance (1234.567) never matches it.
    expect(result.failure?.segmentLabel).toBe(' الرصيد 5785\\.636JOD');
    // matchedPrefix is the last-good (unconstrained, unanchored) partial
    // match, which — because the preceding `to_account` capture is a
    // greedy, unconstrained `.+` in that shorter prefix — overshoots past
    // its own "intended" boundary to the end of the string (see the
    // doc comment in diagnosePattern). It's still a real substring of the
    // sms that was actually matched, and does cover through the point
    // where the pattern and the sms actually diverge.
    expect(result.failure?.matchedPrefix).toContain('الرصيد ');
  });

  it('(d) synthetic case — failing segment is a named group, not a literal', () => {
    const result = diagnosePattern('Amount: (?<amount>\\d+) USD', 'Amount: abc USD');
    expect(result.matched).toBe(false);
    expect(result.failure).toEqual({
      segmentIndex: 1,
      segmentKind: 'group',
      segmentLabel: 'amount',
      matchedPrefix: 'Amount: ',
    });
  });

  it('(e) zero-segment edge case — empty pattern has no segments to parse', () => {
    // An empty pattern always matches trivially (0-width match at index 0),
    // so diagnosePattern never actually reaches the zero-segment failure
    // branch through its own public path — documented here as the real,
    // correct behavior for this input.
    const result = diagnosePattern('', 'anything');
    expect(result.matched).toBe(true);
    expect(result.groups).toEqual({});

    // The zero-segment defensive branch itself (kept in diagnosePattern as
    // a safety net for a pathological input this parser doesn't otherwise
    // anticipate) is exercised directly via the parser it depends on.
    expect(parsePatternSegments('')).toEqual([]);
  });

  it('parses top-level segments without nesting into an unnamed sub-group', () => {
    const segments = parsePatternSegments('foo (?:bar) (?<baz>\\d+)');
    expect(segments).toEqual([
      { kind: 'literal', text: 'foo (?:bar) ' },
      { kind: 'group', text: '(?<baz>\\d+)', name: 'baz' },
    ]);
  });

  it('handles a matched pattern with no named groups at all', () => {
    const result = diagnosePattern('hello world', 'say hello world today');
    expect(result.matched).toBe(true);
    expect(result.groups).toEqual({});
  });
});

describe('projectFields', () => {
  it('projects capture groups onto field_map targets, skipping null-mapped captures', () => {
    const extracted = projectFields(
      { amount: 'amount', currency: 'currency', merchant: null },
      { amount: '42.500', currency: 'JOD', merchant: 'SUPERMART' },
    );
    expect(extracted).toEqual({ amount: '42.500', currency: 'JOD' });
  });

  it('skips a mapped field whose capture group did not participate in the match', () => {
    const extracted = projectFields(
      { amount: 'amount', optional: 'card' },
      { amount: '10.000' },
    );
    expect(extracted).toEqual({ amount: '10.000' });
  });

  it('a null-mapped ignore_N capture group produces no extra key in ExtractedFields (fieldMap.ignore_0 = null)', () => {
    const extracted = projectFields(
      { amount: 'amount', ignore_0: null },
      { amount: '10.000', ignore_0: '002808799932' },
    );
    expect(extracted).toEqual({ amount: '10.000' });
    expect(Object.keys(extracted)).not.toContain('ignore_0');
  });

  // Dynamic-token Phase B — a `token:<name>` fieldMap marker is truthy (unlike
  // ignore_N's null) but is not one of the 8 real ExtractedFields keys;
  // projectFields must not let it leak in as a bogus property.
  it('a token:<name>-mapped tok_N capture group produces no extra key in ExtractedFields', () => {
    const extracted = projectFields(
      { amount: 'amount', tok_0: 'token:ref' },
      { amount: '10.000', tok_0: '002808799932' },
    );
    expect(extracted).toEqual({ amount: '10.000' });
    expect(Object.keys(extracted)).not.toContain('tok_0');
    expect(Object.keys(extracted)).not.toContain('token:ref');
    expect(Object.keys(extracted)).not.toContain('ref');
  });
});

describe('projectTokens', () => {
  it('collects token:<name>-mapped captures keyed by name, prefix stripped', () => {
    const tokenValues = projectTokens(
      { amount: 'amount', tok_0: 'token:ref', tok_1: 'token:auth_code' },
      { amount: '10.000', tok_0: '002808799932', tok_1: '1122' },
    );
    expect(tokenValues).toEqual({ ref: '002808799932', auth_code: '1122' });
  });

  it('returns an empty object when the type has no token spans at all', () => {
    const tokenValues = projectTokens(
      { amount: 'amount', ignore_0: null },
      { amount: '10.000', ignore_0: 'xyz' },
    );
    expect(tokenValues).toEqual({});
  });

  it('skips a mapped token whose capture group did not participate in the match', () => {
    const tokenValues = projectTokens(
      { amount: 'amount', tok_0: 'token:ref' },
      { amount: '10.000' },
    );
    expect(tokenValues).toEqual({});
  });
});

// #226/#39-adjacent — Settings > Banks ⋮ menu "Ignore" toggle on a message
// type (distinct from ignoreRules, which is a separate bank-scoped regex).
describe('classify — type-level ignored flag', () => {
  const type: MessageTypeRow = {
    id: 99,
    pattern: String.raw`Purchase of (?<currency>[A-Z]{3}) (?<amount>[\d.,]+)`,
    fieldMap: { currency: 'currency', amount: 'amount' },
    autoApprove: false,
    ignored: true,
  };

  it('routes a matching message to ignored, with no typeId or extraction', () => {
    const result = classify('Purchase of JOD 12.500', [], [type]);
    expect(result.outcome).toBe('ignored');
    expect(result).not.toHaveProperty('typeId');
    expect(result).not.toHaveProperty('extracted');
  });

  it('still falls through to pending_triage when the ignored type does not match', () => {
    const result = classify('Some unrelated SMS', [], [type]);
    expect(result.outcome).toBe('pending_triage');
  });

  it('an ignored type does not block a later non-ignored type from matching', () => {
    const laterType: MessageTypeRow = {
      id: 100,
      pattern: String.raw`Refund of (?<currency>[A-Z]{3}) (?<amount>[\d.,]+)`,
      fieldMap: { currency: 'currency', amount: 'amount' },
      autoApprove: false,
    };
    const result = classify('Refund of JOD 5.000', [], [type, laterType]);
    expect(result.outcome).toBe('pending_review');
    if (result.outcome === 'pending_review' || result.outcome === 'auto_approved') {
      expect(result.typeId).toBe(100);
    }
  });
});

// Dynamic-token regression — an ignore span (see regex-builder.ts's SpanField)
// tagging the trailing REF number, run through the real classify() pipeline
// end to end: the built pattern must still classify successfully and the
// resulting ExtractedFields must carry no 'ignore_0' key at all.
describe('classify — pattern with an ignore span (dynamic-token regression)', () => {
  it('matches and extracts no ignore_0 key, on both the original REF and a different one', () => {
    const sample =
      'JO تم قيد حركة سحب بمبلغ 200.000 JOD من حسابكم 500*0000 لدى Corner Shop Store بتاريخ 22/08/2031 الساعة 15:22 .الرصيد المتوفر 1500.250 .  REF 002808799932';
    // The original message body — same shape, different date/time and a
    // different trailing REF value.
    const variantMessage =
      'JO تم قيد حركة سحب بمبلغ 200.000 JOD من حسابكم 500*0000 لدى Corner Shop Store بتاريخ 23/08/2031 الساعة 15:22 .الرصيد المتوفر 1500.250 .  REF 002808796778';

    const spanFor = (source: string, value: string, field: Span['field']): Span => {
      const start = source.indexOf(value);
      return { start, end: start + value.length, field };
    };

    const spans: Span[] = [
      spanFor(sample, '200.000', 'amount'),
      spanFor(sample, 'JOD', 'currency'),
      spanFor(sample, '500*0000', 'from_account'),
      spanFor(sample, '22/08/2031', 'date'),
      spanFor(sample, '15:22', 'time'),
      spanFor(sample, '1500.250', 'available_balance'),
      spanFor(sample, '002808799932', 'ignore'),
    ];

    const { pattern, fieldMap } = buildPattern(sample, spans);

    const type: MessageTypeRow = {
      id: 26,
      pattern,
      fieldMap,
      autoApprove: false,
    };

    const result = classify(variantMessage, [], [type]);
    expect(result.outcome).toBe('pending_review');
    if (result.outcome === 'pending_review' || result.outcome === 'auto_approved') {
      expect(result.typeId).toBe(26);
      expect(result.extracted.date).toBe('23/08/2031');
      expect(result.extracted.amount).toBe('200.000');
      expect(Object.keys(result.extracted)).not.toContain('ignore_0');
    }
  });
});

// Dynamic-token Phase B — a `token:<name>` span, run through the real classify()
// pipeline end to end: the captured value must land in ClassifyResult's
// tokenValues keyed by name, and must NOT leak into ExtractedFields.
describe('classify — pattern with a named token span (dynamic tokens, Phase B)', () => {
  it('captures the tagged value into tokenValues.ref, not into extracted', () => {
    const sample = 'Withdrawal of JOD 42.500 REF 002808799932';
    const spanFor = (value: string, field: Span['field']): Span => {
      const start = sample.indexOf(value);
      return { start, end: start + value.length, field };
    };

    const spans: Span[] = [
      spanFor('JOD', 'currency'),
      spanFor('42.500', 'amount'),
      spanFor('002808799932', 'token:ref'),
    ];

    const { pattern, fieldMap } = buildPattern(sample, spans);

    const type: MessageTypeRow = {
      id: 99,
      pattern,
      fieldMap,
      autoApprove: false,
    };

    const result = classify(sample, [], [type]);
    expect(result.outcome).toBe('pending_review');
    if (result.outcome === 'pending_review' || result.outcome === 'auto_approved') {
      expect(result.tokenValues).toEqual({ ref: '002808799932' });
      expect(Object.keys(result.extracted)).not.toContain('ref');
      expect(Object.keys(result.extracted)).not.toContain('tok_0');
    }
  });

  it('tokenValues is an empty object (not undefined) when the type has no token spans', () => {
    const sample = 'Withdrawal of JOD 42.500';
    const spanFor = (value: string, field: Span['field']): Span => {
      const start = sample.indexOf(value);
      return { start, end: start + value.length, field };
    };
    const spans: Span[] = [spanFor('JOD', 'currency'), spanFor('42.500', 'amount')];
    const { pattern, fieldMap } = buildPattern(sample, spans);

    const type: MessageTypeRow = {
      id: 100,
      pattern,
      fieldMap,
      autoApprove: false,
    };

    const result = classify(sample, [], [type]);
    expect(result.outcome).toBe('pending_review');
    if (result.outcome === 'pending_review' || result.outcome === 'auto_approved') {
      expect(result.tokenValues).toEqual({});
    }
  });
});

describe('#335 staticAmount fallback', () => {
  const mk = (over: Partial<MessageTypeRow>): MessageTypeRow => ({
    id: 1, pattern: String.raw`eStatement (?<amount>[\d.]+)?`, fieldMap: { amount: 'amount' }, autoApprove: false, ...over,
  });
  const amountOf = (r: ReturnType<typeof classify>) => (r as { extracted: { amount?: string | null } }).extracted.amount;

  it('fills in when the pattern captured no amount', () => {
    expect(amountOf(classify('eStatement ', [], [mk({ staticAmount: '3.5' })]))).toBe('3.5');
  });
  it('a tagged amount wins', () => {
    expect(amountOf(classify('eStatement 9.25', [], [mk({ staticAmount: '3.5' })]))).toBe('9.25');
  });
  it('null staticAmount leaves amount empty', () => {
    expect(amountOf(classify('eStatement ', [], [mk({ staticAmount: null })]))).toBeFalsy();
  });
});
