// #262 — pickRefusal (the Edit popups' greyed From/To rows) uses the same
// SOURCE_DESTS rules as posting (fitAccountIds). Placeholder names only.
import { describe, it, expect } from 'vitest';
import { indexAccountTypes, pickRefusal, fitAccountIds, AccountKindError, type FixedDirection } from './account-kinds.js';

const ACCOUNTS = [
  { id: '1', name: 'Placeholder Bank', type: 'asset' },
  { id: '2', name: 'Placeholder Savings', type: 'asset' },
  { id: '3', name: 'Placeholder Loan', type: 'liabilities' },
  { id: '4', name: 'Placeholder Card', type: 'liabilities' },
  { id: '5', name: 'Placeholder Shop', type: 'expense' },
  { id: '6', name: 'Placeholder Employer', type: 'revenue' },
  { id: '7', name: 'Placeholder Cash', type: 'cash' },
];
const index = indexAccountTypes(ACCOUNTS);
const byId = (id: string) => ({ name: ACCOUNTS.find((a) => a.id === id)!.name, id: Number(id) });
const BANK = byId('1'), LOAN = byId('3'), SHOP = byId('5'), EMPLOYER = byId('6');
const NEW_NAME = { name: 'Placeholder New Payee', id: null };

describe('pickRefusal: fixed types', () => {
  it('withdrawal To: an asset is refused from an asset, with the reason; a liability is fine from an asset, refused from a liability', () => {
    expect(pickRefusal('withdrawal', 'destination', 'asset', BANK, index))
      .toBe("Firefly doesn't accept an asset account as the To of a withdrawal from an asset account");
    expect(pickRefusal('withdrawal', 'destination', 'liabilities', BANK, index)).toBeNull();
    expect(pickRefusal('withdrawal', 'destination', 'liabilities', LOAN, index))
      .toBe("Firefly doesn't accept a liability as the To of a withdrawal from a liability");
  });

  it('withdrawal From: revenue/expense refused; a liability is refused when the To is a liability', () => {
    expect(pickRefusal('withdrawal', 'source', 'revenue', null, index)).toBe("Firefly doesn't accept a revenue account as the From of a withdrawal");
    expect(pickRefusal('withdrawal', 'source', 'expense', SHOP, index)).toBe("Firefly doesn't accept an expense account as the From of a withdrawal");
    expect(pickRefusal('withdrawal', 'source', 'liabilities', SHOP, index)).toBeNull();
    expect(pickRefusal('withdrawal', 'source', 'liabilities', LOAN, index))
      .toBe("Firefly doesn't accept a liability as the From of a withdrawal to a liability");
    // A To Firefly doesn't have is created as an expense: both of yours fit.
    expect(pickRefusal('withdrawal', 'source', 'asset', NEW_NAME, index)).toBeNull();
  });

  it('deposit: From expense/asset refused; To liability refused from a liability, fine from revenue or a new name', () => {
    expect(pickRefusal('deposit', 'source', 'expense', BANK, index)).toBe("Firefly doesn't accept an expense account as the From of a deposit");
    expect(pickRefusal('deposit', 'source', 'asset', BANK, index)).toBe("Firefly doesn't accept an asset account as the From of a deposit");
    expect(pickRefusal('deposit', 'destination', 'liabilities', LOAN, index))
      .toBe("Firefly doesn't accept a liability as the To of a deposit from a liability");
    expect(pickRefusal('deposit', 'destination', 'liabilities', EMPLOYER, index)).toBeNull();
    expect(pickRefusal('deposit', 'destination', 'liabilities', NEW_NAME, index)).toBeNull();
    expect(pickRefusal('deposit', 'destination', 'expense', EMPLOYER, index)).toBe("Firefly doesn't accept an expense account as the To of a deposit from a revenue account");
  });

  it('transfer: asset → asset and liability → liability only', () => {
    expect(pickRefusal('transfer', 'destination', 'asset', BANK, index)).toBeNull();
    expect(pickRefusal('transfer', 'destination', 'liabilities', BANK, index))
      .toBe("Firefly doesn't accept a liability as the To of a transfer from an asset account");
    expect(pickRefusal('transfer', 'source', 'asset', LOAN, index))
      .toBe("Firefly doesn't accept an asset account as the From of a transfer to a liability");
  });

  it('other side unknown: only the side\'s own set applies', () => {
    expect(pickRefusal('withdrawal', 'destination', 'asset', null, index)).toBe("Firefly doesn't accept an asset account as the To of a withdrawal");
    expect(pickRefusal('withdrawal', 'destination', 'liabilities', null, index)).toBeNull();
    expect(pickRefusal('deposit', 'destination', 'expense', null, index)).not.toBeNull();
  });
});

describe('pickRefusal: Dynamic (direction decided from both sides)', () => {
  it('greys nothing while the other side is unknown or the type is undecidable', () => {
    for (const t of ['asset', 'liabilities', 'expense', 'revenue', 'cash']) {
      expect(pickRefusal(null, 'source', t, null, index)).toBeNull();
      expect(pickRefusal(null, 'destination', t, null, index)).toBeNull();
    }
    expect(pickRefusal(null, 'destination', 'expense', NEW_NAME, index)).toBeNull(); // new name → expense: undecidable
  });

  it('asset ↔ liability is a withdrawal or deposit: nothing greyed', () => {
    expect(pickRefusal(null, 'destination', 'liabilities', BANK, index)).toBeNull();
    expect(pickRefusal(null, 'destination', 'asset', LOAN, index)).toBeNull();
    expect(pickRefusal(null, 'source', 'liabilities', BANK, index)).toBeNull();
  });

  it('greys what the decided type refuses: a revenue To after your account (a withdrawal), an expense From before your account (a deposit)', () => {
    expect(pickRefusal(null, 'destination', 'revenue', BANK, index))
      .toBe("Firefly doesn't accept a revenue account as the To of a withdrawal from an asset account");
    expect(pickRefusal(null, 'source', 'expense', LOAN, index))
      .toBe("Firefly doesn't accept an expense account as the From of a deposit");
    expect(pickRefusal(null, 'destination', 'expense', BANK, index)).toBeNull();
    expect(pickRefusal(null, 'source', 'revenue', BANK, index)).toBeNull();
  });
});

// One source of truth: for every picked pair, the picker refuses the To
// exactly when posting would stop the same pick (both ids picked).
describe('pickRefusal agrees with fitAccountIds (posting)', () => {
  const directions: FixedDirection[] = ['withdrawal', 'deposit', 'transfer'];
  for (const direction of directions) {
    it(direction, () => {
      for (const from of ACCOUNTS) {
        for (const to of ACCOUNTS) {
          if (from.id === to.id) continue;
          const picked = { source: Number(from.id), destination: Number(to.id) };
          let postError: string | null = null;
          try { fitAccountIds(direction, { source: from.name, destination: to.name }, picked, index); }
          catch (e) { if (!(e instanceof AccountKindError)) throw e; postError = e.message; }
          const fromRefused = pickRefusal(direction, 'source', from.type, { name: to.name, id: Number(to.id) }, index);
          const toRefused = pickRefusal(direction, 'destination', to.type, { name: from.name, id: Number(from.id) }, index);
          expect(postError !== null, `${direction} ${from.type} → ${to.type}`).toBe(fromRefused !== null || toRefused !== null);
        }
      }
    });
  }
});
