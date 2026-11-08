import { useState, useEffect } from 'preact/hooks';
import type { FireflyAccount } from '../lib/firefly.js';
import { indexAccountTypes, yourAccountId } from '../lib/account-kinds.js';
import { FIREFLY_ACCOUNTS_CHANGED_EVENT } from '../lib/firefly-accounts-event.js';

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

// Account kind label for a From/To cell. By Firefly id when the row carries one
// (resolvedFromId/ToId — exact for same-name twins, #262), else by name; a name with
// several kinds follows posting's "your account wins" rule (yourAccountId). Names match
// case-insensitively. A row shows no label if nothing matches, rather than a guess.
// #266: `ready` is false only while the first fetch is in flight (true again on
// failure) so callers can hold a blank, line-height-reserving label meanwhile.
// #267: refetches on FIREFLY_ACCOUNTS_CHANGED_EVENT without dropping `ready`.
export interface AccountKindLookup { get(name: string, id?: number | null): string | undefined }
const EMPTY: AccountKindLookup = { get: () => undefined };

function buildLookup(accounts: FireflyAccount[]): AccountKindLookup {
  const index = indexAccountTypes(accounts);
  return {
    get(name, id) {
      const byId = id != null ? index.byId.get(String(id)) : undefined;
      if (byId !== undefined) return shortCategoryLabel(byId);
      const yours = yourAccountId(name, index);
      const type = yours != null ? index.byId.get(String(yours)) : index.byName.get(name.trim().toLowerCase())?.[0]?.type;
      return type !== undefined ? shortCategoryLabel(type) : undefined;
    },
  };
}

export function useFireflyAccountLookup(): { lookup: AccountKindLookup; ready: boolean } {
  const [lookup, setLookup] = useState<AccountKindLookup>(EMPTY);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = () => fetch('/api/firefly-accounts')
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) { setReady(true); return; }
        const accounts = await res.json() as FireflyAccount[];
        if (cancelled) return;
        setLookup(buildLookup(accounts));
        setReady(true);
      })
      .catch(() => { if (!cancelled) setReady(true); /* Firefly unreachable — lookup stays as it was */ });
    load();
    window.addEventListener(FIREFLY_ACCOUNTS_CHANGED_EVENT, load);
    return () => { cancelled = true; window.removeEventListener(FIREFLY_ACCOUNTS_CHANGED_EVENT, load); };
  }, []);

  return { lookup, ready };
}
