// #259 — Save step of the Edit popup: create every account staged in the
// From/To pickers in Firefly before the row itself is saved.
import { notify } from './notify.js';
import { withFireflyAuthAction } from '../lib/firefly-auth.js';
import type { AccountFieldValue } from './FireflyAccountSelect.js';
import type { EditDirection } from './DirectionSuffix.js';
import { FIREFLY_ACCOUNTS_CHANGED_EVENT } from '../lib/firefly-accounts-event.js';
import { pickRefusal, type AccountTypeIndex, type FixedDirection } from '../lib/account-kinds.js';

export interface StagedResult {
  // Firefly's real name for a staged name (an existing account found by a
  // case-insensitive match keeps its own spelling).
  rename: (name: string) => string;
  // true when at least one account was really created (not reused).
  created: boolean;
  // #262 — staged name → the created (or reused) account's Firefly id.
  ids: Map<string, string>;
}

// A stored numeric Firefly id as the picker's string id (undefined = none).
export const idString = (n: number | null | undefined) => (n != null ? String(n) : undefined);

// #262 — a pick from the live list's Firefly id (null: typed, staged or a mapping).
export const pickedId = (v: AccountFieldValue | null) => (v?.kind === 'firefly' && v.id ? Number(v.id) : null);

// #262 — the Firefly id a picked From/To posts by: the created (or reused)
// account's for a staged name, the picked account's for a pick from the live
// list, null for a typed name or a mapping. Sent as manualFrom/ToAccountId.
export function pickedAccountId(v: AccountFieldValue | null, staged: StagedResult): number | null {
  if (v?.kind !== 'firefly') return null;
  const id = v.create ? staged.ids.get(v.name) : v.id;
  return id ? Number(id) : null;
}

// null = a create failed; the error toast is already shown, don't save the row.
export async function createStagedAccounts(values: (AccountFieldValue | null)[]): Promise<StagedResult | null> {
  const names = new Map<string, string>();
  const ids = new Map<string, string>();
  let created = false;
  for (const v of values) {
    if (v?.kind !== 'firefly' || !v.create || names.has(v.name)) continue; // From and To may stage the same name
    const res = await fetch('/api/firefly-accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: v.name, ...v.create }),
    });
    const body = await res.json().catch(() => ({} as Record<string, unknown>));
    if (!res.ok) {
      const earlier = created ? ` "${[...names.values()].join('", "')}" was created; the transaction wasn't saved.` : '';
      void notify.error(`Couldn't create account "${v.name}" in Firefly: ${body.error ?? `Error ${res.status}`}.${earlier}`, withFireflyAuthAction(res));
      return null;
    }
    const account = body.account as { id?: string; name?: string } | undefined;
    names.set(v.name, account?.name ?? v.name);
    if (account?.id) ids.set(v.name, String(account.id));
    if (body.created === true) { created = true; window.dispatchEvent(new Event(FIREFLY_ACCOUNTS_CHANGED_EVENT)); }
  }
  return { rename: (n) => names.get(n) ?? n, created, ids };
}

// #262 — the Review/History Edit popups' From/To `refusal`: greys accounts
// Firefly won't take on that side for the row's type, judged against the
// other picker's current value (a mapping or a staged create counts as
// unknown). Dynamic on Automatic decides per pick (pickRefusal); a row with
// no known type greys nothing (undefined).
export function editSideRefusal(
  target: { typeDirection?: string | null; directionSource?: string; decidedDirection?: FixedDirection | null },
  editDirection: EditDirection,
  other: AccountFieldValue | null,
  side: 'source' | 'destination',
): ((type: string, index: AccountTypeIndex) => string | null) | undefined {
  const dynamic = target.typeDirection === 'dynamic' || target.directionSource === 'override';
  const direction: FixedDirection | null | undefined = dynamic
    ? (editDirection === 'auto' ? null : editDirection)
    : target.decidedDirection ?? undefined;
  if (direction === undefined) return undefined;
  const o = other?.kind === 'firefly' && !other.create && other.name.trim()
    ? { name: other.name, id: other.id ? Number(other.id) : null } : null;
  return (type, index) => pickRefusal(direction, side, type, o, index);
}
