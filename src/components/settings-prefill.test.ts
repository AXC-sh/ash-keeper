import { describe, it, expect } from 'vitest';
import { initialPaneForPrefill, focusTargetForPrefill, type SettingsPrefill } from './SettingsPopup.js';
import type { AccountOverrideEventDetail } from '../lib/account-override-event.js';
import type { AutoTagRuleEventDetail } from '../lib/auto-tag-event.js';

// HDD-TODO #155 — pins Settings' open-and-prefill routing.
//
// The bug this regresses shipped and was found by code review, not by use:
// SettingsButton carried one nullable state per prefill source and is never
// unmounted when Settings closes, so the pane chain tested TRUTHINESS rather
// than recency. One ⇄ account-override click permanently shadowed every
// later ⚡ for the rest of the page session, and once a ⚡ had fired, a plain
// gear click reopened on a stale prefilled rule.
//
// The fix is structural (a single discriminated slot, so a stale prefill has
// nowhere to survive) and these tests exist because the property it buys —
// newest wins, and no prefill means Appearance — is exactly the kind of
// thing a later refactor re-expands into an "a ? ... : b ? ..." chain
// without noticing it has reintroduced precedence.

const overrideDetail: AccountOverrideEventDetail = { accountName: 'Fooddash', token: 1 };
const autoTagDetail: AutoTagRuleEventDetail = {
  typeId: 7,
  typeLabel: 'Main Card Tx (example-bank)',
  fromAccount: 'Main Card',
  toAccount: 'Fooddash',
  category: '🍽️ Takeout',
  tags: ['🪙 Reconcilable'],
  focus: 'category',
  token: 2,
};
const override: SettingsPrefill = { kind: 'account-override', detail: overrideDetail };
const autoTag: SettingsPrefill = { kind: 'auto-tag', detail: autoTagDetail };

describe('auto-approve prefill', () => {
  const aa: SettingsPrefill = { kind: 'auto-approve', detail: { ruleId: 4, alias: 'b', maxAmount: '1.000', token: 3 } };
  it('routes to Rules (#278) and focuses the Rule\'s auto approve switch', () => {
    expect(initialPaneForPrefill(aa)).toBe('rules');
    expect(focusTargetForPrefill(aa)).toEqual({ id: 'ak-auto-approve-focus-target', action: 'focus' });
  });
});

describe('initialPaneForPrefill', () => {
  it('opens on Appearance for a plain gear / Ctrl+, open', () => {
    expect(initialPaneForPrefill(null)).toBe('appearance');
    expect(initialPaneForPrefill(undefined)).toBe('appearance');
  });

  // #278 — the alias and auto tag sources both open the one Rules pane.
  it('routes the alias and auto tag prefills to Rules', () => {
    expect(initialPaneForPrefill(override)).toBe('rules');
    expect(initialPaneForPrefill(autoTag)).toBe('rules');
  });

  it('has no precedence between the kinds — only the slot decides', () => {
    // #278: both now land on Rules; what still differs per kind is the focus
    // target (below). A prefill-less open after either one still lands on
    // Appearance — the mirror bug, where a gear click reopened on a stale
    // prefilled rule.
    let other: SettingsPrefill | null = autoTag;
    other = override;
    expect(focusTargetForPrefill(other)?.id).toBe('ak-account-override-focus-target');
    other = null;
    expect(initialPaneForPrefill(other)).toBe('appearance');
  });
});

describe('focusTargetForPrefill', () => {
  it('reaches for nothing when there is no prefill', () => {
    expect(focusTargetForPrefill(null)).toBeNull();
    expect(focusTargetForPrefill(undefined)).toBeNull();
  });

  it('clicks the account-override target and focuses the auto-tag one', () => {
    // These two actions are NOT interchangeable and the difference is
    // load-bearing: a real .click() opens FireflyAccountSelect's picker
    // panel, which an account override still needs (the user has to choose
    // a target). A ⚡ prefill is already complete, so its target is the add
    // row's commit button — and a synthetic .click() on an antd
    // AutoComplete/Select inside a Modal's open transition is #168 rounds
    // 3-5. If a refactor ever unifies these, this test fails.
    expect(focusTargetForPrefill(override)).toEqual({
      id: 'ak-account-override-focus-target', action: 'click',
    });
    expect(focusTargetForPrefill(autoTag)).toEqual({
      id: 'ak-auto-tag-focus-target', action: 'focus',
    });
  });

  it('targets a different element per kind, so neither can steal the other', () => {
    const a = focusTargetForPrefill(override)!;
    const b = focusTargetForPrefill(autoTag)!;
    expect(a.id).not.toBe(b.id);
  });
});

describe('firefly-token prefill (HDD-TODO #229)', () => {
  const tok: SettingsPrefill = { kind: 'firefly-token', detail: { token: 3 } };
  it('lands on the Firefly pane and focuses the token input', () => {
    expect(initialPaneForPrefill(tok)).toBe('firefly');
    expect(focusTargetForPrefill(tok)).toEqual({ id: 'ak-firefly-token-focus-target', action: 'focus' });
  });
});
