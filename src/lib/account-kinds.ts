// #243 / #262 — the pure account-kind rules shared by posting (actions.ts via
// dynamic-direction.ts) and the Edit popups' From/To pickers: the Dynamic
// decision table and the account types Firefly accepts per side. No db, no
// fetch, so it is safe in the browser bundle.
import type { FireflyAccount } from './firefly.js';
import { fireflyKind } from './new-account.js';

export type FixedDirection = 'withdrawal' | 'deposit' | 'transfer';
export type DirectionSource = 'template' | 'dynamic' | 'override';

// byName: lower-cased trimmed name → every live Firefly account carrying that
// name (expense and revenue accounts may share a name, and #262 an expense and
// a liability). byId: Firefly account id → its `type`.
export interface AccountTypeIndex {
  byName: Map<string, { id?: string; type: string }[]>;
  byId: Map<string, string>;
}

type Kind = 'asset' | 'liability' | 'external' | 'unknown';

const key = (name: string) => name.trim().toLowerCase();

export function indexAccountTypes(accounts: (Pick<FireflyAccount, 'name' | 'type'> & { id?: string })[]): AccountTypeIndex {
  const index: AccountTypeIndex = { byName: new Map(), byId: new Map() };
  for (const a of accounts) {
    const k = key(a.name);
    if (!index.byName.has(k)) index.byName.set(k, []);
    index.byName.get(k)!.push({ id: a.id, type: a.type });
    if (a.id != null) index.byId.set(a.id, a.type);
  }
  return index;
}

// Live type strings: 'asset', 'liabilities' (debt/loan/mortgage), 'expense',
// 'revenue', 'cash', 'initial-balance' — see firefly-api-response-shape §2.
// #262: a known Firefly id (picked by hand, or yourAccountId below) decides by
// that account's own type; an id Firefly no longer has falls back to the name,
// as Firefly itself does (source_name is sent beside source_id).
function kindOf(name: string | null, index: AccountTypeIndex, id?: number | null): Kind {
  const byId = id != null ? index.byId.get(String(id)) : undefined;
  if (byId !== undefined) {
    const k = fireflyKind(byId);
    return k === 'other' ? 'unknown' : k;
  }
  // No name at all is not "a name not in Firefly": nothing to decide on.
  if (name == null || !name.trim()) return 'unknown';
  const accounts = index.byName.get(key(name));
  if (!accounts) return 'external';
  const kinds = new Set(accounts.map((a) => fireflyKind(a.type)));
  const asset = kinds.has('asset');
  const liability = kinds.has('liability');
  // YOUR account (asset or liability) wins over a same-named expense/revenue.
  if (asset !== liability) return asset ? 'asset' : 'liability';
  if (asset) return 'unknown'; // both an asset and a liability by that name
  // Only expense/revenue → treated like a new expense/revenue. Anything else
  // (a cash or initial-balance account) is undecidable.
  return kinds.size === 1 && kinds.has('external') ? 'external' : 'unknown';
}

// #278 — "My accounts" in the Rules pane: a Rule whose name (or picked id) is
// one of YOUR Firefly accounts (asset or liability). Computed, never stored.
export function isYourAccount(name: string | null, index: AccountTypeIndex, id?: number | null): boolean {
  const k = kindOf(name, index, id);
  return k === 'asset' || k === 'liability';
}

// #262 — a name with no picked id that Firefly has as exactly one of YOUR
// accounts (asset or liability) AND as an expense/revenue: the id of yours
// (the account kindOf decided on), so the post can't land on the other one.
// null otherwise — a unique name keeps posting by name alone.
export function yourAccountId(name: string | null, index: AccountTypeIndex): number | null {
  if (name == null || !name.trim()) return null;
  const accounts = index.byName.get(key(name)) ?? [];
  const yours = accounts.filter((a) => ['asset', 'liability'].includes(fireflyKind(a.type)));
  const external = accounts.some((a) => fireflyKind(a.type) === 'external');
  return yours.length === 1 && external && yours[0].id != null ? Number(yours[0].id) : null;
}

// #262 M3 — the account types Firefly accepts per side, from config/firefly.php
// `source_dests` (AccountValidator's $combinations): a source must be a key, a
// destination must be listed under the source's own type. Live API type
// strings: Loan/Debt/Mortgage all read 'liabilities' and are interchangeable
// in every row. An id outside its set is refused (withdrawal destination,
// deposit source) or ignored in favour of the name by Firefly, so it is never sent.
const SOURCE_DESTS: Record<FixedDirection, Record<string, string[]>> = {
  withdrawal: { asset: ['expense', 'liabilities', 'cash'], liabilities: ['expense', 'cash'] },
  deposit: { revenue: ['asset', 'liabilities'], cash: ['asset', 'liabilities'], liabilities: ['asset'] },
  transfer: { asset: ['asset'], liabilities: ['liabilities'] },
};

export function fitsSource(direction: FixedDirection, type: string): boolean {
  return type in SOURCE_DESTS[direction];
}

export function fitsDestination(direction: FixedDirection, sourceType: string, type: string): boolean {
  return SOURCE_DESTS[direction][sourceType]?.includes(type) ?? false;
}

// The type Firefly validates the source as, which picks the destination's set:
// a sent id's own type; by name, the one matching account among the valid
// source types. A deposit source by name always validates as a new revenue
// account (DepositValidation::validateDepositSource). null = can't tell.
export function postedSourceType(direction: FixedDirection, name: string | null, id: number | null, index: AccountTypeIndex): string | null {
  if (id != null && index.byId.has(String(id))) return index.byId.get(String(id))!;
  if (direction === 'deposit') return 'revenue';
  if (name == null || !name.trim()) return null;
  const types = new Set((index.byName.get(key(name)) ?? []).map((a) => a.type).filter((t) => fitsSource(direction, t)));
  return types.size === 1 ? [...types][0] : null;
}

const KIND_LABEL: Record<string, string> = {
  asset: 'an asset account', liabilities: 'a liability', expense: 'an expense account', revenue: 'a revenue account', cash: 'a cash account',
};
const label = (type: string) => KIND_LABEL[type] ?? `a ${type} account`;

// A picked id (Edit, alias, the type's From/To, a card mapping) whose account
// kind Firefly refuses on that side: stopped before posting, never sent.
export class AccountKindError extends Error {}

// #262 M3 — the ids a post sends, checked against SOURCE_DESTS. A picked id of
// the wrong kind throws AccountKindError. A side without one gets your
// account's id (yourAccountId) only where that kind fits, else posts by name
// as before #262; noLookup skips that per side (S1, edit re-push). An id the
// index doesn't know is left as is (Firefly falls back to the name).
export function fitAccountIds(
  direction: FixedDirection,
  names: { source: string | null; destination: string | null },
  picked: { source: number | null; destination: number | null },
  index: AccountTypeIndex,
  noLookup: { source?: boolean; destination?: boolean } = {},
): { source: number | null; destination: number | null } {
  const typeOf = (id: number | null) => (id != null ? index.byId.get(String(id)) : undefined);
  const pickHint = 'Edit, or the type, card mapping or alias that sets it';

  let source = picked.source;
  const pickedSourceType = typeOf(source);
  if (pickedSourceType !== undefined && !fitsSource(direction, pickedSourceType)) {
    throw new AccountKindError(`From "${names.source}" is ${label(pickedSourceType)} in Firefly; a ${direction} can't come from one. Pick another From account (${pickHint}).`);
  }
  if (source == null && !noLookup.source) {
    const yours = yourAccountId(names.source, index);
    if (yours != null && fitsSource(direction, typeOf(yours)!)) source = yours;
  }

  const sourceType = postedSourceType(direction, names.source, source, index);
  let destination = picked.destination;
  const pickedDestinationType = typeOf(destination);
  if (pickedDestinationType !== undefined && sourceType != null && !fitsDestination(direction, sourceType, pickedDestinationType)) {
    throw new AccountKindError(`To "${names.destination}" is ${label(pickedDestinationType)} in Firefly; a ${direction} from ${label(sourceType)} can't go to one. Pick another To account (${pickHint}).`);
  }
  if (destination == null && !noLookup.destination) {
    const yours = yourAccountId(names.destination, index);
    if (yours != null && sourceType != null && fitsDestination(direction, sourceType, typeOf(yours)!)) destination = yours;
  }
  return { source, destination };
}

const RULE: Record<'asset' | 'liability' | 'external', Record<'asset' | 'liability' | 'external', FixedDirection | null>> = {
  asset: { asset: 'transfer', liability: 'withdrawal', external: 'withdrawal' },
  liability: { asset: 'deposit', liability: 'transfer', external: 'withdrawal' },
  external: { asset: 'deposit', liability: 'deposit', external: null },
};

export function decideDirection(
  from: string | null, to: string | null, index: AccountTypeIndex,
  ids: { from?: number | null; to?: number | null } = {},
): FixedDirection | null {
  const f = kindOf(from, index, ids.from);
  const t = kindOf(to, index, ids.to);
  if (f === 'unknown' || t === 'unknown') return null;
  return RULE[f][t];
}


// #262 — the destination's type for the From picker's dependent rule: a known
// id's type; by name the one type Firefly has under it; a name Firefly lacks
// is created as an expense on a withdrawal (nothing else can be created).
// null = can't tell (ambiguous name, or nothing to go on).
function postedDestinationType(direction: FixedDirection, name: string | null, id: number | null, index: AccountTypeIndex): string | null {
  if (id != null && index.byId.has(String(id))) return index.byId.get(String(id))!;
  if (name == null || !name.trim()) return null;
  const types = new Set((index.byName.get(key(name)) ?? []).map((a) => a.type));
  if (types.size === 0) return direction === 'withdrawal' ? 'expense' : null;
  return types.size === 1 ? [...types][0] : null;
}

// #262 — the Edit popups' From/To pickers grey an account Firefly would refuse
// there: the reason, or null when Firefly accepts it. Same SOURCE_DESTS as
// fitAccountIds (posting). `other` is the other side as currently picked
// (null = unknown: only the side's own set applies). direction null = Dynamic:
// the type is decided from both sides (RULE), so a pick is refused only when
// the decided type refuses it; nothing is refused while that is undecidable.
export function pickRefusal(
  direction: FixedDirection | null,
  side: 'source' | 'destination',
  type: string,
  other: { name: string | null; id: number | null } | null,
  index: AccountTypeIndex,
): string | null {
  if (direction === null) {
    if (!other) return null;
    const k = fireflyKind(type);
    const mine: Kind = k === 'other' ? 'unknown' : k;
    const theirs = kindOf(other.name, index, other.id);
    if (mine === 'unknown' || theirs === 'unknown') return null;
    const decided = side === 'source' ? RULE[mine][theirs] : RULE[theirs][mine];
    return decided ? pickRefusal(decided, side, type, other, index) : null;
  }
  const refusal = `Firefly doesn't accept ${label(type)} as the ${side === 'source' ? 'From' : 'To'} of a ${direction}`;
  if (side === 'source') {
    if (!fitsSource(direction, type)) return refusal;
    const destinationType = other ? postedDestinationType(direction, other.name, other.id, index) : null;
    return destinationType && !fitsDestination(direction, type, destinationType) ? `${refusal} to ${label(destinationType)}` : null;
  }
  const sourceType = other ? postedSourceType(direction, other.name, other.id, index) : null;
  if (sourceType) return fitsDestination(direction, sourceType, type) ? null : `${refusal} from ${label(sourceType)}`;
  return Object.values(SOURCE_DESTS[direction]).some((types) => types.includes(type)) ? null : refusal;
}
