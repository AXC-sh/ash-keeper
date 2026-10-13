import { useState, useEffect } from 'preact/hooks';
import type { FireflyAccount } from '../lib/firefly.js';

// account.type -> a short human label for the second line under a resolved
// account/merchant name in the From/To columns. Deliberately terser than
// FireflyAccountSelect's categoryLabel() ("Asset Accounts") since this is
// inline row subtext, not a dropdown group heading.
function shortCategoryLabel(type: string): string {
  switch (type) {
    case 'asset': return 'Asset account';
    case 'expense': return 'Expense account';
    case 'revenue': return 'Revenue account';
    default: return 'Liability account';
  }
}

// Name -> Firefly account type label, keyed lowercase for case-insensitive
// matching against extractedFromAccount/extractedToAccount/resolvedFrom,
// none of which are guaranteed to match a live Firefly account's casing
// exactly.
// Matching is by name only (no separate id/number mapping exists yet) — a
// row shows no second line at all if nothing matches, rather than a guess.
export function useFireflyAccountLookup(): Map<string, string> {
  const [lookup, setLookup] = useState<Map<string, string>>(new Map());

  useEffect(() => {
    let cancelled = false;
    fetch('/api/firefly-accounts')
      .then(async (res) => {
        if (cancelled || !res.ok) return;
        const accounts = await res.json() as FireflyAccount[];
        if (cancelled) return;
        setLookup(new Map(accounts.map((a) => [a.name.toLowerCase(), shortCategoryLabel(a.type)])));
      })
      .catch(() => { /* Firefly unreachable — lookup just stays empty */ });
    return () => { cancelled = true; };
  }, []);

  return lookup;
}
