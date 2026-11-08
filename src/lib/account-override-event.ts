// HDD-TODO #155 — cross-island signal for the From/To table cells' new
// "override this account" shortcut icon (AccountCell.tsx). ReviewTable/
// HistoryTable and SettingsButton are three separate Preact roots
// (client:only, no shared component tree), so a window CustomEvent is the
// established idiom for this — same pattern as ashkeeper:font-size-change
// (SettingsPopup.tsx) / ashkeeper:obfuscate-change (useBalanceObfuscation.ts).
// Those two flow outward *from* Settings; this is the first inward-flowing
// use (a table cell telling Settings to open and prefill itself).
export const ACCOUNT_OVERRIDE_EVENT = 'ashkeeper:open-account-override';

export interface AccountOverrideEventDetail {
  accountName: string;
  // Date.now(), not just a dedupe key — clicking the shortcut again for a
  // *different* account while Settings is already open on the Account
  // overrides pane needs to re-fire the prefill+focus effect even though
  // the pane itself doesn't unmount. A plain accountName-only payload
  // wouldn't change if the user clicked the same cell twice in a row.
  token: number;
}

// Guards the empty/placeholder-account case here too (not just via
// AccountCell's own !value early return) so any future caller doesn't have
// to remember to check first.
export function requestAccountOverride(accountName: string | null | undefined) {
  if (!accountName) return;
  window.dispatchEvent(new CustomEvent<AccountOverrideEventDetail>(ACCOUNT_OVERRIDE_EVENT, {
    detail: { accountName, token: Date.now() },
  }));
}
