// HDD-TODO #243 — a message type with direction 'dynamic' gets its Firefly
// transaction type per row, from the Firefly account types of the row's
// resolved From/To accounts (Firefly's own transaction-type rules):
//
//   From \ To             | asset    | liability  | expense / not in Firefly
//   asset                 | transfer | withdrawal | withdrawal
//   liability             | deposit  | transfer   | withdrawal
//   revenue / not in FF   | deposit  | deposit    | undecidable
//
// A row's own messages.direction overrides the rule. Undecidable → null:
// the caller must never post a guess.
import { eq } from 'drizzle-orm';
import type { AppDb } from '../db/index.js';
import { settings } from '../db/schema.js';
import { listAccounts } from './firefly.js';
import { decideDirection, indexAccountTypes, type AccountTypeIndex, type DirectionSource, type FixedDirection } from './account-kinds.js';

// The pure rules (no db, no fetch) live in account-kinds.ts so the browser
// pickers use the same ones (#262); re-exported for existing importers.
export * from './account-kinds.js';

// shortcut: 30 s in-process cache per Firefly URL+token, so a bulk approve or a
// list page costs one accounts fetch. An account created or retyped in Firefly
// within that window is missed; add explicit invalidation if that bites.
const CACHE_TTL_MS = 30_000;
let cache: { key: string; at: number; index: AccountTypeIndex } | null = null;

export function clearAccountTypeCache(): void {
  cache = null;
}

// Throws FireflyConnectionError when Firefly is unreachable or rejects the call.
export async function fetchAccountTypeIndex(url: string, token: string): Promise<AccountTypeIndex> {
  const k = `${url}\n${token}`;
  if (cache && cache.key === k && Date.now() - cache.at < CACHE_TTL_MS) return cache.index;
  const index = indexAccountTypes(await listAccounts(url, token));
  cache = { key: k, at: Date.now(), index };
  return index;
}

// List pages give Firefly this long before showing rows as "unknown" (#243).
export const LIST_LOOKUP_TIMEOUT_MS = 2_000;

// List pages: null when Firefly is unconfigured, unreachable, or slower than
// LIST_LOOKUP_TIMEOUT_MS (rows then get directionUnknown; Approve reports the
// real error). A late reply still fills the cache for the next load.
export async function tryAccountTypeIndex(db: AppDb): Promise<AccountTypeIndex | null> {
  const cfg = db.select().from(settings).where(eq(settings.id, 1)).get();
  if (!cfg?.fireflyUrl || !cfg.fireflyToken) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fetchAccountTypeIndex(cfg.fireflyUrl, cfg.fireflyToken),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), LIST_LOOKUP_TIMEOUT_MS); }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface ListRow {
  source: string;
  direction: FixedDirection | null;
  typeDirection: FixedDirection | 'dynamic' | null;
  resolvedFrom: string | null;
  resolvedTo: string | null;
  // #262 — the Firefly id a side posts by, when one is known (attachResolved*).
  resolvedFromId?: number | null;
  resolvedToId?: number | null;
}

// Review/History/GET /api/messages: decidedDirection + directionSource per
// row, from the same resolvedFrom/resolvedTo the From/To columns show (what
// posts). At most one accounts fetch, and only when a row needs it.
// directionUnknown: a dynamic row that needed the accounts and could not get
// them (Firefly down/slow/unconfigured) — not the same as undecidable.
export async function attachDecidedDirection<T extends ListRow>(
  rows: T[],
  db: AppDb,
): Promise<(T & { decidedDirection: FixedDirection | null; directionSource: DirectionSource; directionUnknown: boolean })[]> {
  const needsIndex = rows.some((r) => r.typeDirection === 'dynamic' && !r.direction);
  const index = needsIndex ? await tryAccountTypeIndex(db) : null;
  return rows.map((r) => {
    if (r.typeDirection === 'dynamic') {
      if (r.direction) return { ...r, decidedDirection: r.direction, directionSource: 'override' as const, directionUnknown: false };
      const decided = index ? decideDirection(r.resolvedFrom, r.resolvedTo, index, { from: r.resolvedFromId, to: r.resolvedToId }) : null;
      return { ...r, decidedDirection: decided, directionSource: 'dynamic' as const, directionUnknown: !index };
    }
    // Fixed type; a typeless row has only a manual transaction's own direction (else null).
    const decided = r.typeDirection ?? (r.source === 'manual_tx' ? r.direction : null);
    return { ...r, decidedDirection: decided, directionSource: 'template' as const, directionUnknown: false };
  });
}
