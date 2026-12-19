import { describe, it, expect } from 'vitest';
import { prefillLanding, coversText, kindLine } from './RulesPane.js';

// #278 — Settings → Rules: where each row action lands, and the wizard's Covers line.
const rule = (id: number, accountName: string, smsNames: string[] = []) => ({
  id, accountName, accountId: null, autoApprove: false, autoApproveMaxAmount: null,
  matches: smsNames.map((smsName, i) => ({ id: id * 10 + i, smsName, isPattern: false })), tagLines: [],
  kind: { alias: smsNames.length > 0, tag: false, approve: false }, myAccount: null,
});
const RULES = [rule(1, 'Shop Alias', ['PERSON ORIGINAL']), rule(2, 'Fooddash')];

describe('prefillLanding', () => {
  it('"Always approve this payee" opens that Rule\'s card with the cap prefilled', () => {
    expect(prefillLanding({ kind: 'auto-approve', detail: { ruleId: 1, alias: 'Shop Alias', maxAmount: '12.500', token: 1 } }, RULES))
      .toEqual({ card: 1, cap: '12.500' });
  });

  it('the auto tag ⚡ opens the card of the Rule named after the row\'s To, with the line prefilled', () => {
    const detail = { typeId: 7, typeLabel: 'T', fromAccount: 'Main Card', toAccount: 'Fooddash', category: 'Food', tags: ['a'], focus: 'category' as const, token: 1 };
    expect(prefillLanding({ kind: 'auto-tag', detail }, RULES)).toEqual({
      card: 2, tag: { typeId: 7, from: { kind: 'firefly', name: 'Main Card' }, category: 'Food', tags: ['a'] },
    });
  });

  it('the auto tag ⚡ with no Rule by that name opens the wizard on Auto tag, alias skipped', () => {
    const detail = { typeId: 7, typeLabel: 'T', fromAccount: null, toAccount: 'New Shop', category: 'Food', tags: [], focus: 'category' as const, token: 1 };
    expect(prefillLanding({ kind: 'auto-tag', detail }, RULES)).toEqual({
      wizard: { step: 2, match: 'New Shop', alias: null, tag: { typeId: 7, from: null, category: 'Food', tags: [] }, focus: 'tag' },
    });
  });

  // Owner: "Open that Rule's card" when the name already belongs to a Rule.
  it('"Override this account" on a Rule\'s own name or one of its SMS names opens that card, header focused', () => {
    expect(prefillLanding({ kind: 'account-override', detail: { accountName: 'Fooddash', token: 1 } }, RULES)).toEqual({ card: 2, focusHead: true });
    expect(prefillLanding({ kind: 'account-override', detail: { accountName: 'PERSON ORIGINAL', token: 1 } }, RULES)).toEqual({ card: 1, focusHead: true });
  });

  it('"Override this account" opens the wizard on Alias with the name as the SMS name', () => {
    expect(prefillLanding({ kind: 'account-override', detail: { accountName: 'SOME NAME', token: 1 } }, RULES)).toEqual({
      wizard: { step: 1, match: 'SOME NAME', alias: null, tag: { typeId: null, from: null, category: '', tags: [] }, focus: 'alias' },
    });
  });

  it('nothing to land on without a prefill', () => {
    expect(prefillLanding(null, RULES)).toBeNull();
  });
});

describe('coversText', () => {
  const tokens = new Map([['branch', '\\d+']]);
  const seen = ['SHOP 12', 'SHOP 207', 'SHOP', 'SHOP X1', 'OTHER'];
  it('a token pattern lists the seen names it covers', () => {
    expect(coversText('SHOP {branch}', tokens, seen)).toBe('Covers: SHOP 12 ✓ · SHOP 207 ✓');
  });
  it('an unknown {name} is plain text, and says so', () => {
    expect(coversText('SHOP {store}', tokens, seen)).toBe('Covers no name seen in your messages yet · {store} is not a token, so it is plain text');
  });
  it('an exact name covers itself when seen', () => {
    expect(coversText('OTHER', tokens, seen)).toBe('Covers: OTHER ✓');
  });
  it('more than three hits are counted', () => {
    expect(coversText('{branch}', tokens, ['1', '2', '3', '4', '5'])).toBe('Covers: 1 ✓ · 2 ✓ · 3 ✓ · and 2 more');
  });
});

describe('kindLine', () => {
  it('joins the steps a Rule has', () => {
    expect(kindLine({ alias: true, tag: true, approve: true })).toBe('Alias + Auto tag + Auto approve');
    expect(kindLine({ alias: false, tag: true, approve: false })).toBe('Auto tag');
  });
});
