import { describe, it, expect } from 'vitest';
import {
  resolveAccounts,
  attachResolvedFrom,
  attachResolvedTo,
  resolveMappingChain,
  resolveEffectiveStaticAccounts,
  resolveMessageAccounts,
  toResolutionRow,
  type AccountOverrideRow,
  type RowForResolution,
} from './resolve-accounts.js';
import { compileSmsName } from './rules.js';

// Shared empty-overrides fixture for every existing (pre-HDD-TODO-#154) test
// case — asserts those cases' tier-0..4 behavior is completely unchanged
// when no override is present. The dedicated override-tier coverage below
// uses its own populated arrays instead.
const noOverrides: AccountOverrideRow[] = [];

describe('resolveAccounts', () => {
  const baseType = {
    fromAccount: 'Home Account',
    toAccount: null,
    cardResolvesSide: 'none' as const,
    direction: 'withdrawal' as const,
  };

  it('uses the type\'s static fromAccount when cardResolvesSide is none', () => {
    const result = resolveAccounts(
      { bankSlug: 'example-bank', extractedCard: '1234', extractedFromAccount: null, extractedToAccount: null },
      baseType,
      undefined,
      undefined,
      undefined,
    );
    expect(result.source).toBe('Home Account');
  });

  it('overrides source with the card_accounts mapping when cardResolvesSide is source', () => {
    const result = resolveAccounts(
      { bankSlug: 'example-bank', extractedCard: '1234', extractedFromAccount: null, extractedToAccount: null },
      { ...baseType, cardResolvesSide: 'source' },
      { bankSlug: 'example-bank', kind: 'card', identifier: '1234', accountName: 'Main Card' },
      undefined,
      undefined,
    );
    expect(result.source).toBe('Main Card');
  });

  it('falls back to the static fromAccount when cardResolvesSide is source but no mapping exists', () => {
    const result = resolveAccounts(
      { bankSlug: 'example-bank', extractedCard: '9999', extractedFromAccount: null, extractedToAccount: null },
      { ...baseType, cardResolvesSide: 'source' },
      undefined,
      undefined,
      undefined,
    );
    expect(result.source).toBe('Home Account');
  });

  it('does not touch source when cardResolvesSide is destination', () => {
    const result = resolveAccounts(
      { bankSlug: 'example-bank', extractedCard: '1234', extractedFromAccount: null, extractedToAccount: null },
      { ...baseType, cardResolvesSide: 'destination', direction: 'withdrawal' },
      { bankSlug: 'example-bank', kind: 'card', identifier: '1234', accountName: 'Main Card' },
      undefined,
      undefined,
    );
    expect(result.source).toBe('Home Account');
    expect(result.destination).toBe('Main Card');
  });

  it('falls back destination to the extracted to_account literal when no static toAccount and no mapping', () => {
    const result = resolveAccounts(
      { bankSlug: 'example-bank', extractedCard: null, extractedFromAccount: null, extractedToAccount: 'SUPERMART' },
      baseType,
      undefined,
      undefined,
      undefined,
    );
    expect(result.destination).toBe('SUPERMART');
  });

  it('a card-resolved or type-configured destination always wins over the to_account literal fallback', () => {
    const result = resolveAccounts(
      { bankSlug: 'example-bank', extractedCard: null, extractedFromAccount: null, extractedToAccount: 'SUPERMART' },
      { ...baseType, toAccount: 'Groceries' },
      undefined,
      undefined,
      undefined,
    );
    expect(result.destination).toBe('Groceries');
  });

  it('ignores a card mapping with no extractedCard on the message', () => {
    const result = resolveAccounts(
      { bankSlug: 'example-bank', extractedCard: null, extractedFromAccount: null, extractedToAccount: null },
      { ...baseType, cardResolvesSide: 'source' },
      { bankSlug: 'example-bank', kind: 'card', identifier: '1234', accountName: 'Main Card' },
      undefined,
      undefined,
    );
    expect(result.source).toBe('Home Account');
  });

  // to_account/from_account mapping resolution mirrors card resolution —
  // same test shapes, driven by extractedToAccount/extractedFromAccount and
  // the mapping arg instead of the card equivalents. Side is now implicit
  // in which field is tagged, not a per-type resolvesSide dropdown.
  it('overrides destination with the to_account mapping when a mapping matches', () => {
    const result = resolveAccounts(
      { bankSlug: 'example-bank', extractedCard: null, extractedFromAccount: null, extractedToAccount: '500*1234' },
      baseType,
      undefined,
      undefined,
      { bankSlug: 'example-bank', kind: 'account', identifier: '500*1234', accountName: 'Cliq Suspense' },
    );
    expect(result.destination).toBe('Cliq Suspense');
  });

  it('overrides source with the from_account mapping when a mapping matches', () => {
    const result = resolveAccounts(
      { bankSlug: 'example-bank', extractedCard: null, extractedFromAccount: '500*1234', extractedToAccount: null },
      baseType,
      undefined,
      { bankSlug: 'example-bank', kind: 'account', identifier: '500*1234', accountName: 'Cliq Suspense' },
      undefined,
    );
    expect(result.source).toBe('Cliq Suspense');
  });

  it('falls back to the static toAccount when to_account is tagged but no mapping exists', () => {
    const result = resolveAccounts(
      { bankSlug: 'example-bank', extractedCard: null, extractedFromAccount: null, extractedToAccount: '999*9999' },
      { ...baseType, toAccount: 'Groceries' },
      undefined,
      undefined,
      undefined,
    );
    expect(result.destination).toBe('Groceries');
  });

  it('does not touch source when from_account is tagged but no mapping exists (no literal fallback for from_account)', () => {
    const result = resolveAccounts(
      { bankSlug: 'example-bank', extractedCard: null, extractedFromAccount: '999*9999', extractedToAccount: null },
      baseType,
      undefined,
      undefined,
      undefined,
    );
    expect(result.source).toBe('Home Account');
  });

  it('ignores a from_account mapping with no extractedFromAccount on the message', () => {
    const result = resolveAccounts(
      { bankSlug: 'example-bank', extractedCard: null, extractedFromAccount: null, extractedToAccount: null },
      baseType,
      undefined,
      { bankSlug: 'example-bank', kind: 'account', identifier: '500*1234', accountName: 'Cliq Suspense' },
      undefined,
    );
    expect(result.source).toBe('Home Account');
  });

  it('card resolution (source) and to_account resolution (destination) can apply to different sides on the same message', () => {
    const result = resolveAccounts(
      { bankSlug: 'example-bank', extractedCard: '1234', extractedFromAccount: null, extractedToAccount: '500*1234' },
      { ...baseType, cardResolvesSide: 'source' },
      { bankSlug: 'example-bank', kind: 'card', identifier: '1234', accountName: 'Main Card' },
      undefined,
      { bankSlug: 'example-bank', kind: 'account', identifier: '500*1234', accountName: 'Cliq Suspense' },
    );
    expect(result.source).toBe('Main Card');
    expect(result.destination).toBe('Cliq Suspense');
  });

  // HDD-TODO #101 — tier 1 (cardResolvesSide) must outrank tier 2 (a
  // from_account/to_account tag mapping) on the SAME side; the existing
  // "card resolution (source) and to_account resolution (destination) can
  // apply to different sides" case above doesn't exercise this since it
  // uses two different sides. This forces both tiers to target destination
  // at once.
  it('a card-resolved destination is not overwritten by a to_account mapping on the same side', () => {
    const result = resolveAccounts(
      { bankSlug: 'example-bank', extractedCard: '1234', extractedFromAccount: null, extractedToAccount: '500*1234' },
      { ...baseType, cardResolvesSide: 'destination', direction: 'withdrawal' },
      { bankSlug: 'example-bank', kind: 'card', identifier: '1234', accountName: 'Main Card' },
      undefined,
      { bankSlug: 'example-bank', kind: 'account', identifier: '500*1234', accountName: 'Cliq Suspense' },
    );
    expect(result.destination).toBe('Main Card'); // tier 1 wins, not 'Cliq Suspense' (tier 2)
  });

  it('a card-resolved source is not overwritten by a from_account mapping on the same side', () => {
    const result = resolveAccounts(
      { bankSlug: 'example-bank', extractedCard: '1234', extractedFromAccount: '500*1234', extractedToAccount: null },
      { ...baseType, cardResolvesSide: 'source' },
      { bankSlug: 'example-bank', kind: 'card', identifier: '1234', accountName: 'Main Card' },
      { bankSlug: 'example-bank', kind: 'account', identifier: '500*1234', accountName: 'Cliq Suspense' },
      undefined,
    );
    expect(result.source).toBe('Main Card'); // tier 1 wins, not 'Cliq Suspense' (tier 2)
  });

  it('a card-resolved destination is not clobbered by an unmapped to_account literal (Card Reversal scenario)', () => {
    // Regression case for HDD-TODO #34/#35 — Card Reversal tags a merchant
    // span as to_account purely for description-template use, but
    // destination is already fully determined by card_resolves_side. The
    // merchant text never matches any card_accounts row, so the literal
    // fallback must be gated on the destination still being unset.
    const result = resolveAccounts(
      { bankSlug: 'example-bank', extractedCard: '1234', extractedFromAccount: null, extractedToAccount: 'ONLINE*PAYMENTS TEMP' },
      { fromAccount: 'Google', toAccount: null, cardResolvesSide: 'destination', direction: 'withdrawal' },
      { bankSlug: 'example-bank', kind: 'card', identifier: '1234', accountName: 'Main Card' },
      undefined,
      undefined, // no card_accounts row matches a merchant string
    );
    expect(result.source).toBe('Google');
    expect(result.destination).toBe('Main Card');
  });
});

describe('attachResolvedFrom', () => {
  const cardMappings = [
    { id: 1, bankSlug: 'example-bank', kind: 'card' as const, identifier: '1234', accountName: 'Main Card', targetMappingId: null },
  ];

  it('resolves the card-mapped account name for a card-resolves-source row', () => {
    const [row] = attachResolvedFrom(
      [{
        bankSlug: 'example-bank', extractedCard: '1234', extractedFromAccount: null, extractedToAccount: null,
        typeFromAccount: null, typeToAccount: null,
        typeCardResolvesSide: 'source' as const,
        typeDirection: 'withdrawal' as const,
        typeFromAccountMappingId: null, typeToAccountMappingId: null,
        manualFromAccount: null, manualFromAccountMappingId: null,
        manualToAccount: null, manualToAccountMappingId: null,
      }],
      cardMappings,
      noOverrides,
    );
    expect(row.resolvedFrom).toBe('Main Card');
  });

  it('falls back to the type\'s static fromAccount when no card mapping matches', () => {
    const [row] = attachResolvedFrom(
      [{
        bankSlug: 'example-bank', extractedCard: '9999', extractedFromAccount: null, extractedToAccount: null,
        typeFromAccount: 'Home Account', typeToAccount: null,
        typeCardResolvesSide: 'source' as const,
        typeDirection: 'withdrawal' as const,
        typeFromAccountMappingId: null, typeToAccountMappingId: null,
        manualFromAccount: null, manualFromAccountMappingId: null,
        manualToAccount: null, manualToAccountMappingId: null,
      }],
      cardMappings,
      noOverrides,
    );
    expect(row.resolvedFrom).toBe('Home Account');
  });

  it('is null for a row with no type at all (e.g. an unclassified Triage row)', () => {
    const [row] = attachResolvedFrom(
      [{
        bankSlug: 'example-bank', extractedCard: null, extractedFromAccount: null, extractedToAccount: null,
        typeFromAccount: null, typeToAccount: null,
        typeCardResolvesSide: null,
        typeDirection: 'withdrawal' as const,
        typeFromAccountMappingId: null, typeToAccountMappingId: null,
        manualFromAccount: null, manualFromAccountMappingId: null,
        manualToAccount: null, manualToAccountMappingId: null,
      }],
      cardMappings,
      noOverrides,
    );
    expect(row.resolvedFrom).toBeNull();
  });

  it('preserves the original row fields alongside resolvedFrom', () => {
    const [row] = attachResolvedFrom(
      [{
        bankSlug: 'example-bank', extractedCard: null, extractedFromAccount: null, extractedToAccount: null,
        typeFromAccount: 'Home Account', typeToAccount: null,
        typeCardResolvesSide: 'none' as const,
        typeDirection: 'withdrawal' as const,
        typeFromAccountMappingId: null, typeToAccountMappingId: null,
        manualFromAccount: null, manualFromAccountMappingId: null,
        manualToAccount: null, manualToAccountMappingId: null,
        id: 42,
      }],
      cardMappings,
      noOverrides,
    );
    expect(row.id).toBe(42);
    expect(row.resolvedFrom).toBe('Home Account');
  });

  // HDD-TODO #117 — a tier 1-3 matched row can itself be a chain pointer.
  it('resolves a card mapping that chains to another mapping\'s accountName', () => {
    const chainMappings = [
      { id: 1, bankSlug: 'example-bank', kind: 'card' as const, identifier: '1234', accountName: null, targetMappingId: 2 },
      { id: 2, bankSlug: 'example-bank', kind: 'card' as const, identifier: '9999', accountName: 'Main Card', targetMappingId: null },
    ];
    const [row] = attachResolvedFrom(
      [{
        bankSlug: 'example-bank', extractedCard: '1234', extractedFromAccount: null, extractedToAccount: null,
        typeFromAccount: 'Home Account', typeToAccount: null,
        typeCardResolvesSide: 'source' as const,
        typeDirection: 'withdrawal' as const,
        typeFromAccountMappingId: null, typeToAccountMappingId: null,
        manualFromAccount: null, manualFromAccountMappingId: null,
        manualToAccount: null, manualToAccountMappingId: null,
      }],
      chainMappings,
      noOverrides,
    );
    expect(row.resolvedFrom).toBe('Main Card');
  });

  it('fails loud (null) rather than falling through to the static default when a matched mapping\'s chain is broken', () => {
    const brokenChainMappings = [
      { id: 1, bankSlug: 'example-bank', kind: 'card' as const, identifier: '1234', accountName: null, targetMappingId: 999 },
    ];
    const [row] = attachResolvedFrom(
      [{
        bankSlug: 'example-bank', extractedCard: '1234', extractedFromAccount: null, extractedToAccount: null,
        typeFromAccount: 'Home Account', typeToAccount: null,
        typeCardResolvesSide: 'source' as const,
        typeDirection: 'withdrawal' as const,
        typeFromAccountMappingId: null, typeToAccountMappingId: null,
        manualFromAccount: null, manualFromAccountMappingId: null,
        manualToAccount: null, manualToAccountMappingId: null,
      }],
      brokenChainMappings,
      noOverrides,
    );
    expect(row.resolvedFrom).toBeNull();
  });

  it('resolves a type\'s static fromAccount through a live mapping reference (tier 4)', () => {
    const mappings = [
      { id: 5, bankSlug: 'example-bank', kind: 'account' as const, identifier: 'x', accountName: 'Home Account', targetMappingId: null },
    ];
    const [row] = attachResolvedFrom(
      [{
        bankSlug: 'example-bank', extractedCard: null, extractedFromAccount: null, extractedToAccount: null,
        typeFromAccount: null, typeToAccount: null,
        typeCardResolvesSide: 'none' as const,
        typeDirection: 'withdrawal' as const,
        typeFromAccountMappingId: 5, typeToAccountMappingId: null,
        manualFromAccount: null, manualFromAccountMappingId: null,
        manualToAccount: null, manualToAccountMappingId: null,
      }],
      mappings,
      noOverrides,
    );
    expect(row.resolvedFrom).toBe('Home Account');
  });
});

describe('attachResolvedTo', () => {
  const mappings = [
    { id: 1, bankSlug: 'example-bank', kind: 'account' as const, identifier: '500*1234', accountName: 'Cliq Suspense', targetMappingId: null },
  ];

  it('resolves the account-mapped name for a to_account-tagged row', () => {
    const [row] = attachResolvedTo(
      [{
        bankSlug: 'example-bank', extractedCard: null, extractedFromAccount: null, extractedToAccount: '500*1234',
        typeFromAccount: null, typeToAccount: null,
        typeCardResolvesSide: 'none' as const,
        typeDirection: 'withdrawal' as const,
        typeFromAccountMappingId: null, typeToAccountMappingId: null,
        manualFromAccount: null, manualFromAccountMappingId: null,
        manualToAccount: null, manualToAccountMappingId: null,
      }],
      mappings,
      noOverrides,
    );
    expect(row.resolvedTo).toBe('Cliq Suspense');
  });

  it('falls back to the extracted to_account literal when nothing resolves', () => {
    const [row] = attachResolvedTo(
      [{
        bankSlug: 'example-bank', extractedCard: null, extractedFromAccount: null, extractedToAccount: 'SUPERMART',
        typeFromAccount: null, typeToAccount: null,
        typeCardResolvesSide: 'none' as const,
        typeDirection: 'withdrawal' as const,
        typeFromAccountMappingId: null, typeToAccountMappingId: null,
        manualFromAccount: null, manualFromAccountMappingId: null,
        manualToAccount: null, manualToAccountMappingId: null,
      }],
      mappings,
      noOverrides,
    );
    expect(row.resolvedTo).toBe('SUPERMART');
  });

  it('is null for a row with no type at all (e.g. an unclassified Triage row)', () => {
    const [row] = attachResolvedTo(
      [{
        bankSlug: 'example-bank', extractedCard: null, extractedFromAccount: null, extractedToAccount: null,
        typeFromAccount: null, typeToAccount: null,
        typeCardResolvesSide: null,
        typeDirection: 'withdrawal' as const,
        typeFromAccountMappingId: null, typeToAccountMappingId: null,
        manualFromAccount: null, manualFromAccountMappingId: null,
        manualToAccount: null, manualToAccountMappingId: null,
      }],
      mappings,
      noOverrides,
    );
    expect(row.resolvedTo).toBeNull();
  });

  it('resolves a type\'s static toAccount through a live mapping reference (tier 4)', () => {
    const staticMappings = [
      { id: 7, bankSlug: 'example-bank', kind: 'account' as const, identifier: 'x', accountName: 'Groceries', targetMappingId: null },
    ];
    const [row] = attachResolvedTo(
      [{
        bankSlug: 'example-bank', extractedCard: null, extractedFromAccount: null, extractedToAccount: null,
        typeFromAccount: null, typeToAccount: null,
        typeCardResolvesSide: 'none' as const,
        typeDirection: 'withdrawal' as const,
        typeFromAccountMappingId: null, typeToAccountMappingId: 7,
        manualFromAccount: null, manualFromAccountMappingId: null,
        manualToAccount: null, manualToAccountMappingId: null,
      }],
      staticMappings,
      noOverrides,
    );
    expect(row.resolvedTo).toBe('Groceries');
  });
});

describe('resolveMappingChain', () => {
  it('returns the accountName directly when the start row is not a pointer', () => {
    const mappings = [
      { id: 1, bankSlug: 'example-bank', kind: 'account' as const, identifier: 'x', accountName: 'Home Account', targetMappingId: null },
    ];
    expect(resolveMappingChain(mappings, 1)).toBe('Home Account');
  });

  it('walks a multi-hop chain to the final accountName', () => {
    const mappings = [
      { id: 1, bankSlug: 'example-bank', kind: 'account' as const, identifier: 'a', accountName: null, targetMappingId: 2 },
      { id: 2, bankSlug: 'example-bank', kind: 'account' as const, identifier: 'b', accountName: null, targetMappingId: 3 },
      { id: 3, bankSlug: 'example-bank', kind: 'account' as const, identifier: 'c', accountName: 'Final', targetMappingId: null },
    ];
    expect(resolveMappingChain(mappings, 1)).toBe('Final');
  });

  it('returns null when the chain points at a nonexistent row', () => {
    const mappings = [
      { id: 1, bankSlug: 'example-bank', kind: 'account' as const, identifier: 'a', accountName: null, targetMappingId: 999 },
    ];
    expect(resolveMappingChain(mappings, 1)).toBeNull();
  });

  it('returns null when startId itself does not exist', () => {
    expect(resolveMappingChain([], 1)).toBeNull();
  });

  it('gives up past MAX_MAPPING_CHAIN_DEPTH rather than looping forever on a cycle', () => {
    // A→B→A — a genuine cycle. Not constructible via the real write path
    // (card_accounts has no edit route today), but the guard must still
    // terminate rather than hang if one is ever created by hand.
    const mappings = [
      { id: 1, bankSlug: 'example-bank', kind: 'account' as const, identifier: 'a', accountName: null, targetMappingId: 2 },
      { id: 2, bankSlug: 'example-bank', kind: 'account' as const, identifier: 'b', accountName: null, targetMappingId: 1 },
    ];
    expect(resolveMappingChain(mappings, 1)).toBeNull();
  });

  it('returns null for a chain longer than MAX_MAPPING_CHAIN_DEPTH even without a cycle', () => {
    const mappings = Array.from({ length: 12 }, (_, i) => ({
      id: i + 1, bankSlug: 'example-bank', kind: 'account' as const, identifier: String(i),
      accountName: i === 11 ? 'Deep Final' : null,
      targetMappingId: i === 11 ? null : i + 2,
    }));
    expect(resolveMappingChain(mappings, 1)).toBeNull();
  });
});

describe('resolveEffectiveStaticAccounts', () => {
  it('uses the plain text field when set, ignoring a mapping id', () => {
    const result = resolveEffectiveStaticAccounts(
      { fromAccount: 'Home Account', toAccount: null, fromAccountMappingId: 1, toAccountMappingId: null },
      [{ id: 1, bankSlug: 'example-bank', kind: 'account' as const, identifier: 'x', accountName: 'Other', targetMappingId: null }],
    );
    expect(result.fromAccount).toBe('Home Account');
  });

  it('follows the mapping id when the plain text field is unset', () => {
    const result = resolveEffectiveStaticAccounts(
      { fromAccount: null, toAccount: null, fromAccountMappingId: 1, toAccountMappingId: null },
      [{ id: 1, bankSlug: 'example-bank', kind: 'account' as const, identifier: 'x', accountName: 'Main Card', targetMappingId: null }],
    );
    expect(result.fromAccount).toBe('Main Card');
  });

  it('is null when neither the plain text field nor a mapping id is set', () => {
    const result = resolveEffectiveStaticAccounts(
      { fromAccount: null, toAccount: null, fromAccountMappingId: null, toAccountMappingId: null },
      [],
    );
    expect(result.fromAccount).toBeNull();
    expect(result.toAccount).toBeNull();
  });
});

// HDD-TODO #133 — tier 0, the per-message manual override checked before
// tiers 1-4 (card/from_account/to_account tag matches, the to_account
// literal fallback, and the type's static fallback). resolveMessageAccounts
// is exercised directly here (rather than through attachResolvedFrom/
// attachResolvedTo) since it's the actual entry point both
// buildFireflyPayloadForMessage and the display helpers converge on.
describe('resolveMessageAccounts — tier 0 manual override', () => {
  const baseRow = {
    bankSlug: 'example-bank',
    extractedCard: '1234',
    extractedFromAccount: null,
    extractedToAccount: null,
    typeFromAccount: 'Home Account',
    typeToAccount: 'Groceries',
    typeCardResolvesSide: 'source' as const,
    typeDirection: 'withdrawal' as const,
    typeFromAccountMappingId: null,
    typeToAccountMappingId: null,
    manualFromAccount: null,
    manualFromAccountMappingId: null,
    manualToAccount: null,
    manualToAccountMappingId: null,
  };
  const cardMappings = [
    { id: 1, bankSlug: 'example-bank', kind: 'card' as const, identifier: '1234', accountName: 'Main Card', targetMappingId: null },
  ];

  it('a literal manualFromAccount overrides the card-mapping tier entirely', () => {
    const result = resolveMessageAccounts(
      { ...baseRow, manualFromAccount: 'Manually Picked' },
      cardMappings,
      noOverrides,
    );
    expect(result.source).toBe('Manually Picked'); // not 'Main Card' (tier 1)
    expect(result.destination).toBe('Groceries'); // destination untouched — no override on that side
  });

  it('a manualFromAccountMappingId resolves through resolveMappingChain, same as tier 4', () => {
    const chainMappings = [
      ...cardMappings,
      { id: 2, bankSlug: 'example-bank', kind: 'account' as const, identifier: 'x', accountName: 'Chained Account', targetMappingId: null },
    ];
    const result = resolveMessageAccounts(
      { ...baseRow, manualFromAccountMappingId: 2 },
      chainMappings,
      noOverrides,
    );
    expect(result.source).toBe('Chained Account');
  });

  it('a manualFromAccountMappingId pointing at a chain (not a direct name) resolves through multiple hops', () => {
    const chainMappings = [
      ...cardMappings,
      { id: 2, bankSlug: 'example-bank', kind: 'account' as const, identifier: 'x', accountName: null, targetMappingId: 3 },
      { id: 3, bankSlug: 'example-bank', kind: 'account' as const, identifier: 'y', accountName: 'Final Hop', targetMappingId: null },
    ];
    const result = resolveMessageAccounts(
      { ...baseRow, manualFromAccountMappingId: 2 },
      chainMappings,
      noOverrides,
    );
    expect(result.source).toBe('Final Hop');
  });

  it('a broken-chain manualFromAccountMappingId still wins (null) rather than falling through to tier 1-4', () => {
    const brokenChainMappings = [
      ...cardMappings,
      { id: 2, bankSlug: 'example-bank', kind: 'account' as const, identifier: 'x', accountName: null, targetMappingId: 999 },
    ];
    const result = resolveMessageAccounts(
      { ...baseRow, manualFromAccountMappingId: 2 },
      brokenChainMappings,
      noOverrides,
    );
    // Not 'Main Card' (tier 1, which would otherwise match extractedCard
    // '1234') — the override is present but unresolvable, so it fails loud.
    expect(result.source).toBeNull();
  });

  it('falls through to tiers 1-4 unchanged when no manual override is set on either side (regression check)', () => {
    const result = resolveMessageAccounts(baseRow, cardMappings, noOverrides);
    expect(result.source).toBe('Main Card'); // tier 1 — card mapping
    expect(result.destination).toBe('Groceries'); // tier 4 — type's static toAccount
  });

  it('resolves From and To overrides independently — a To override does not affect an unset From side', () => {
    const result = resolveMessageAccounts(
      { ...baseRow, manualToAccount: 'Manually Picked Destination' },
      cardMappings,
      noOverrides,
    );
    expect(result.source).toBe('Main Card'); // tier 1, unaffected by the To override
    expect(result.destination).toBe('Manually Picked Destination');
  });

  it('both sides can be overridden independently at once', () => {
    const result = resolveMessageAccounts(
      { ...baseRow, manualFromAccount: 'Override Source', manualToAccount: 'Override Destination' },
      cardMappings,
      noOverrides,
    );
    expect(result.source).toBe('Override Source');
    expect(result.destination).toBe('Override Destination');
  });
});

// HDD-TODO #154 — the global account_overrides redirect, applied as a final
// step after every other tier (0-4) has already decided a side's name.
describe('resolveMessageAccounts — global account_overrides redirect (HDD-TODO #154)', () => {
  const baseRow = {
    bankSlug: 'example-bank',
    extractedCard: '1234',
    extractedFromAccount: null,
    extractedToAccount: null,
    typeFromAccount: 'Home Account',
    typeToAccount: 'Groceries',
    typeCardResolvesSide: 'source' as const,
    typeDirection: 'withdrawal' as const,
    typeFromAccountMappingId: null,
    typeToAccountMappingId: null,
    manualFromAccount: null,
    manualFromAccountMappingId: null,
    manualToAccount: null,
    manualToAccountMappingId: null,
  };
  const cardMappings = [
    { id: 1, bankSlug: 'example-bank', kind: 'card' as const, identifier: '1234', accountName: 'Main Card', targetMappingId: null },
  ];

  it('redirects a tier-1 (card mapping) resolved name when a matching override exists', () => {
    const overrides = [{ originalAccountName: 'Main Card', overrideAccountName: 'Savings Jar' }];
    const result = resolveMessageAccounts(baseRow, cardMappings, overrides);
    expect(result.source).toBe('Savings Jar'); // tier 1 resolved 'Main Card', then redirected
    expect(result.destination).toBe('Groceries'); // no matching override on this side — unchanged
  });

  it('redirects a tier-4 (type static default) resolved name when a matching override exists', () => {
    const overrides = [{ originalAccountName: 'Groceries', overrideAccountName: 'Correct Expense' }];
    const result = resolveMessageAccounts(baseRow, cardMappings, overrides);
    expect(result.destination).toBe('Correct Expense');
  });

  it('redirects a tier-0 (manual override) resolved name too — applies after every tier, including tier 0', () => {
    const overrides = [{ originalAccountName: 'Manually Picked', overrideAccountName: 'Actually This One' }];
    const result = resolveMessageAccounts(
      { ...baseRow, manualFromAccount: 'Manually Picked' },
      cardMappings,
      overrides,
    );
    expect(result.source).toBe('Actually This One');
  });

  it('unposted-recipient scenario — a resolved name that does not yet exist as a real Firefly account can still be overridden', () => {
    const overrides = [{ originalAccountName: 'SAMPLE RECIPIENT TWO', overrideAccountName: 'LOCAL AND BAKERY' }];
    const result = resolveMessageAccounts(
      { ...baseRow, typeToAccount: 'SAMPLE RECIPIENT TWO' },
      cardMappings,
      overrides,
    );
    expect(result.destination).toBe('LOCAL AND BAKERY');
  });

  it('leaves tier 0-4 resolution completely unchanged when no override matches (regression guard)', () => {
    const overrides = [{ originalAccountName: 'Some Unrelated Account', overrideAccountName: 'Irrelevant' }];
    const result = resolveMessageAccounts(baseRow, cardMappings, overrides);
    expect(result.source).toBe('Main Card'); // tier 1, unchanged
    expect(result.destination).toBe('Groceries'); // tier 4, unchanged
  });

  it('matches exact original name only after trimming whitespace, case-sensitive', () => {
    const overrides = [{ originalAccountName: '  Main Card  ', overrideAccountName: 'Savings Jar' }];
    const result = resolveMessageAccounts(baseRow, cardMappings, overrides);
    expect(result.source).toBe('Savings Jar');

    const caseMismatch = [{ originalAccountName: 'MAIN CARD', overrideAccountName: 'Savings Jar' }];
    const caseResult = resolveMessageAccounts(baseRow, cardMappings, caseMismatch);
    expect(caseResult.source).toBe('Main Card'); // case-sensitive — no match, unchanged
  });

  it('passes through a null side unchanged (a broken tier 1-3 chain) rather than treating it as a match', () => {
    const brokenChainMappings = [
      { id: 1, bankSlug: 'example-bank', kind: 'card' as const, identifier: '1234', accountName: null, targetMappingId: 999 },
    ];
    const overrides = [{ originalAccountName: 'Main Card', overrideAccountName: 'Savings Jar' }];
    const result = resolveMessageAccounts(baseRow, brokenChainMappings, overrides);
    expect(result.source).toBeNull(); // still fails loud — override never sees a null accountName as a match
  });

  it('applies through attachResolvedFrom/attachResolvedTo, not just resolveMessageAccounts directly', () => {
    const overrides = [{ originalAccountName: 'Main Card', overrideAccountName: 'Savings Jar' }];
    const [fromRow] = attachResolvedFrom([baseRow], cardMappings, overrides);
    const [toRow] = attachResolvedTo([baseRow], cardMappings, overrides);
    expect(fromRow.resolvedFrom).toBe('Savings Jar');
    expect(toRow.resolvedTo).toBe('Groceries'); // no override on the destination side here
  });
});

// Auto-tag rules — the shared RowForResolution builder. Its whole reason to exist
// is that the Firefly-posting path and the auto-tag matcher must construct
// this argument identically apart from the one deliberate difference
// (tier 0), so both settings of includeManual are pinned here.
describe('toResolutionRow', () => {
  const msg = {
    bankSlug: 'example-bank',
    extractedCard: '1234',
    extractedFromAccount: null,
    extractedToAccount: 'Fooddash',
    manualFromAccount: 'Hand Picked Source',
    manualFromAccountMappingId: null,
    manualToAccount: 'Grill House',
    manualToAccountMappingId: null,
  };
  const type = {
    fromAccount: 'Main Card',
    toAccount: null,
    cardResolvesSide: 'source' as const,
    direction: 'withdrawal' as const,
    fromAccountMappingId: null,
    toAccountMappingId: null,
  };

  it('carries the manual tier-0 fields through by default', () => {
    const row = toResolutionRow(msg, type);
    expect(row.manualFromAccount).toBe('Hand Picked Source');
    expect(row.manualToAccount).toBe('Grill House');
  });

  it('nulls every manual tier-0 field when includeManual is false', () => {
    const row = toResolutionRow(msg, type, { includeManual: false });
    expect(row.manualFromAccount).toBeNull();
    expect(row.manualFromAccountMappingId).toBeNull();
    expect(row.manualToAccount).toBeNull();
    expect(row.manualToAccountMappingId).toBeNull();
  });

  it('nulls the mapping-id half of a tier-0 pair too, not just the literal', () => {
    const row = toResolutionRow(
      { ...msg, manualFromAccount: null, manualFromAccountMappingId: 7, manualToAccount: null, manualToAccountMappingId: 9 },
      type,
      { includeManual: false },
    );
    expect(row.manualFromAccountMappingId).toBeNull();
    expect(row.manualToAccountMappingId).toBeNull();
  });

  it('copies the type fields verbatim regardless of includeManual', () => {
    for (const opts of [undefined, { includeManual: false }]) {
      const row = toResolutionRow(msg, type, opts);
      expect(row.typeFromAccount).toBe('Main Card');
      expect(row.typeToAccount).toBeNull();
      expect(row.typeCardResolvesSide).toBe('source');
      expect(row.extractedToAccount).toBe('Fooddash');
      expect(row.bankSlug).toBe('example-bank');
    }
  });

  it('resolves to the pre-redirect name with includeManual: false and the redirected name with it on', () => {
    const cardMappings = [
      { id: 1, bankSlug: 'example-bank', kind: 'card' as const, identifier: '1234', accountName: 'Main Card', targetMappingId: null },
    ];
    const posting = resolveMessageAccounts(toResolutionRow(msg, type), cardMappings, noOverrides);
    expect(posting.destination).toBe('Grill House'); // tier 0 wins — what actually posts

    const matching = resolveMessageAccounts(toResolutionRow(msg, type, { includeManual: false }), cardMappings, noOverrides);
    expect(matching.destination).toBe('Fooddash'); // Decision 4 — what an auto-tag rule matches on
    expect(matching.source).toBe('Main Card'); // tier 1, not the manual source
  });
});

// Auto-tag rules — attachResolvedFrom/attachResolvedTo now attach a SECOND name
// per side: the tier-0-excluded ("ingest-time") one an auto-tag rule
// actually matches on. Without it the ⚡ create-a-rule button cannot
// prefill a manually-redirected row, which is precisely the feature's own
// motivating case (To hand-redirected Fooddash -> Grill House).
describe('attachResolved* — ingestResolved fields (tier 0 excluded)', () => {
  const baseRow = {
    bankSlug: 'example-bank',
    extractedCard: '1234',
    extractedFromAccount: null,
    extractedToAccount: 'Fooddash',
    typeFromAccount: null,
    typeToAccount: null,
    typeCardResolvesSide: 'source' as const,
    typeDirection: 'withdrawal' as const,
    typeFromAccountMappingId: null,
    typeToAccountMappingId: null,
    manualFromAccount: null,
    manualFromAccountMappingId: null,
    manualToAccount: null,
    manualToAccountMappingId: null,
  };
  const cardMappings = [
    { id: 1, bankSlug: 'example-bank', kind: 'card' as const, identifier: '1234', accountName: 'Main Card', targetMappingId: null },
    { id: 2, bankSlug: 'example-bank', kind: 'account' as const, identifier: 'shi', accountName: 'Grill House', targetMappingId: null },
  ];

  it('attaches identical values on both sides when the row carries no manual override', () => {
    const [fromRow] = attachResolvedFrom([baseRow], cardMappings, noOverrides);
    const [toRow] = attachResolvedTo([baseRow], cardMappings, noOverrides);
    expect(fromRow.resolvedFrom).toBe('Main Card');
    expect(fromRow.ingestResolvedFrom).toBe('Main Card');
    expect(toRow.resolvedTo).toBe('Fooddash');
    expect(toRow.ingestResolvedTo).toBe('Fooddash');
  });

  // A hand-redirected shape exactly.
  it('splits the two on a manually redirected To side', () => {
    const row = { ...baseRow, manualToAccount: 'Grill House' };
    const [toRow] = attachResolvedTo([row], cardMappings, noOverrides);
    expect(toRow.resolvedTo).toBe('Grill House'); // tier 0 — what posts, what the To column shows
    expect(toRow.ingestResolvedTo).toBe('Fooddash'); // tiers 1-4 — what a rule matches on
  });

  it('splits the two on a manually redirected From side', () => {
    const row = { ...baseRow, manualFromAccount: 'Savings Jar' };
    const [fromRow] = attachResolvedFrom([row], cardMappings, noOverrides);
    expect(fromRow.resolvedFrom).toBe('Savings Jar');
    expect(fromRow.ingestResolvedFrom).toBe('Main Card');
  });

  it('strips a mapping-id manual override too, not just a literal one', () => {
    const row = { ...baseRow, manualToAccountMappingId: 2 };
    const [toRow] = attachResolvedTo([row], cardMappings, noOverrides);
    expect(toRow.resolvedTo).toBe('Grill House');
    expect(toRow.ingestResolvedTo).toBe('Fooddash');
  });

  it('leaves the other side untouched when only one side is redirected', () => {
    const row = { ...baseRow, manualToAccount: 'Grill House' };
    const [fromRow] = attachResolvedFrom([row], cardMappings, noOverrides);
    expect(fromRow.resolvedFrom).toBe('Main Card');
    expect(fromRow.ingestResolvedFrom).toBe('Main Card');
  });

  // The account_overrides redirect is NOT tier 0 — it applies to the
  // ingest-time name as well, since it is a global "account X is always
  // actually account Y" rule that was already in force when the message
  // was classified.
  it('still applies the global account_overrides redirect to the ingest-time name', () => {
    const overrides = [{ originalAccountName: 'Fooddash', overrideAccountName: 'Fooddash Market' }];
    const [plain] = attachResolvedTo([baseRow], cardMappings, overrides);
    expect(plain.resolvedTo).toBe('Fooddash Market');
    expect(plain.ingestResolvedTo).toBe('Fooddash Market');

    const redirected = { ...baseRow, manualToAccount: 'Grill House' };
    const [row] = attachResolvedTo([redirected], cardMappings, overrides);
    expect(row.resolvedTo).toBe('Grill House'); // tier 0 wins, no override matches it
    expect(row.ingestResolvedTo).toBe('Fooddash Market'); // tiers 1-4, then redirected
  });

  // HDD-TODO #217 — a typeless row resolves only through tier 0 (that is
  // where a manual transaction keeps its From/To); the ingest-time name
  // stays null on both sides, since no auto-tag rule can match a typeless row.
  it('typeless row: only tier 0 resolves, ingest names stay null', () => {
    const typeless = { ...baseRow, typeCardResolvesSide: null, manualToAccount: 'Grill House' };
    const [fromRow] = attachResolvedFrom([typeless], cardMappings, noOverrides);
    const [toRow] = attachResolvedTo([typeless], cardMappings, noOverrides);
    expect(fromRow.resolvedFrom).toBeNull();
    expect(fromRow.ingestResolvedFrom).toBeNull();
    expect(toRow.resolvedTo).toBe('Grill House');
    expect(toRow.ingestResolvedTo).toBeNull();
  });

  it('agrees with what the auto-tag matcher would see via toResolutionRow', () => {
    const msg = {
      bankSlug: 'example-bank',
      extractedCard: '1234',
      extractedFromAccount: null,
      extractedToAccount: 'Fooddash',
      manualFromAccount: null,
      manualFromAccountMappingId: null,
      manualToAccount: 'Grill House',
      manualToAccountMappingId: null,
    };
    const type = {
      fromAccount: null, toAccount: null, cardResolvesSide: 'source' as const, direction: 'withdrawal' as const,
      fromAccountMappingId: null, toAccountMappingId: null,
    };
    // The whole point of the shared helper: the name the ⚡ button prefills
    // and the name the seeder matches on must be the same string.
    const matcherSees = resolveMessageAccounts(
      toResolutionRow(msg, type, { includeManual: false }), cardMappings, noOverrides,
    );
    const [displayRow] = attachResolvedTo([{ ...baseRow, manualToAccount: 'Grill House' }], cardMappings, noOverrides);
    expect(displayRow.ingestResolvedTo).toBe(matcherSees.destination);
  });
});

describe('#204 deposit from_account literal source', () => {
  const msg = (from: string | null) => ({ bankSlug: 'b', extractedCard: null, extractedFromAccount: from, extractedToAccount: null });
  const type = (direction: 'withdrawal' | 'deposit' | 'transfer') =>
    ({ fromAccount: 'Transaction Reversals', toAccount: 'Main', cardResolvesSide: 'none' as const, direction });
  const map = { bankSlug: 'b', kind: 'account' as const, identifier: 'SUPERMART', accountName: 'Mapped' };

  it('deposit + captured merchant, no mapping -> literal beats static', () => {
    expect(resolveAccounts(msg('SUPERMART'), type('deposit'), undefined, undefined, undefined).source).toBe('SUPERMART');
  });
  it('deposit + matching mapping -> mapping wins', () => {
    expect(resolveAccounts(msg('SUPERMART'), type('deposit'), undefined, map, undefined).source).toBe('Mapped');
  });
  it('deposit + nothing captured -> static fallback', () => {
    expect(resolveAccounts(msg(null), type('deposit'), undefined, undefined, undefined).source).toBe('Transaction Reversals');
  });
  it.each(['withdrawal', 'transfer'] as const)('%s + captured from_account, no mapping -> static unchanged', (d) => {
    expect(resolveAccounts(msg('500*1234'), type(d), undefined, undefined, undefined).source).toBe('Transaction Reversals');
  });

  const row = (over: Partial<RowForResolution> = {}): RowForResolution => ({
    bankSlug: 'b', extractedCard: null, extractedFromAccount: 'SUPERMART', extractedToAccount: null,
    typeFromAccount: 'Transaction Reversals', typeToAccount: 'Main', typeCardResolvesSide: 'none', typeDirection: 'deposit',
    typeFromAccountMappingId: null, typeToAccountMappingId: null,
    manualFromAccount: null, manualFromAccountMappingId: null, manualToAccount: null, manualToAccountMappingId: null,
    ...over,
  });
  it('account_overrides still redirects the literal', () => {
    const r = resolveMessageAccounts(row(), [], [{ originalAccountName: 'SUPERMART', overrideAccountName: 'Supermart Revenue' }]);
    expect(r.source).toBe('Supermart Revenue');
  });
  it('manual override still wins', () => {
    expect(resolveMessageAccounts(row({ manualFromAccount: 'Manual' }), [], []).source).toBe('Manual');
  });
});

// #278 Q9 (owner): "{branch} counts as a token only if 'branch' is
// in the Tokens list ... If an exact name and a pattern both match, the exact
// name wins, then the oldest pattern."
describe('resolveMessageAccounts — Rule SMS name {token} patterns (#278 Q9)', () => {
  const tokens = new Map([['branch', '\\d+'], ['any', '\\S+']]);
  const alias = (id: number, smsName: string, rule: string): AccountOverrideRow =>
    ({ id, ruleId: id, originalAccountName: smsName, overrideAccountName: rule, pattern: compileSmsName(smsName, tokens) });
  const row = (to: string): RowForResolution => ({
    bankSlug: 'b', extractedCard: null, extractedFromAccount: null, extractedToAccount: to,
    typeFromAccount: 'Main', typeToAccount: null, typeCardResolvesSide: 'none', typeDirection: 'withdrawal',
    typeFromAccountMappingId: null, typeToAccountMappingId: null,
    manualFromAccount: null, manualFromAccountMappingId: null, manualToAccount: null, manualToAccountMappingId: null,
  });
  const to = (sms: string, aliases: AccountOverrideRow[]) => resolveMessageAccounts(row(sms), [], aliases).destination;

  it('a known token matches its shape only; an unknown {name} is literal text', () => {
    const aliases = [alias(1, 'SUPER MART {branch}', 'Supermart'), alias(2, 'CAFE {nope}', 'Cafe')];
    expect(to('SUPER MART 12', aliases)).toBe('Supermart');
    expect(to('SUPER MART X', aliases)).toBe('SUPER MART X');
    expect(to(' SUPER MART 7 ', aliases)).toBe('Supermart');
    expect(to('CAFE 1', aliases)).toBe('CAFE 1');
    expect(to('CAFE {nope}', aliases)).toBe('Cafe');
    // Regex characters in the literal part are literal.
    expect(to('SUPER.MART 1', [alias(1, 'SUPER.MART {branch}', 'Dot')])).toBe('Dot');
    expect(to('SUPERXMART 1', [alias(1, 'SUPER.MART {branch}', 'Dot')])).toBe('SUPERXMART 1');
  });

  it('an exact name wins over an older pattern; among patterns the oldest wins', () => {
    const aliases = [alias(1, 'SUPER {any}', 'Old pattern'), alias(2, 'SUPER {branch}', 'New pattern'), alias(3, 'SUPER 5', 'Exact')];
    expect(to('SUPER 5', aliases)).toBe('Exact');
    expect(to('SUPER 6', aliases)).toBe('Old pattern');
  });
});
