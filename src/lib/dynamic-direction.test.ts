// HDD-TODO #243 — dynamic Firefly direction: the rule table, the list helper,
// and the posting path (approve / auto-approve / Firefly down), plus pinned
// payloads for the three fixed directions (must not change).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import * as schema from '../db/schema.js';
import { banks, messageTypes, messages, settings } from '../db/schema.js';
import { decideDirection, indexAccountTypes, attachDecidedDirection, clearAccountTypeCache, LIST_LOOKUP_TIMEOUT_MS } from './dynamic-direction.js';
import {
  approveMessage, autoPostMessage, validateDirectionOverride, bulkApproveMessages,
  rematchMessage, retriageMessage, reevaluatePendingTriage,
  DirectionUndecidableError, FireflyPostFailedError,
} from './actions.js';

const ACCOUNTS = [
  { name: 'Main Account', type: 'asset' },
  { name: 'Savings Account', type: 'asset' },
  { name: 'Visa Card', type: 'liabilities' },
  { name: 'Car Loan', type: 'liabilities' },
  { name: 'Supermart', type: 'expense' },
  { name: 'Employer', type: 'revenue' },
  { name: 'Cash account', type: 'cash' },
  { name: 'Twin', type: 'asset' },
  { name: 'Twin', type: 'liabilities' },
];
const index = indexAccountTypes(ACCOUNTS);

describe('decideDirection — every cell of the rule table', () => {
  it.each([
    // from, to, expected
    ['Main Account', 'Savings Account', 'transfer'],          // asset → asset
    ['Main Account', 'Visa Card', 'withdrawal'],         // asset → liability
    ['Main Account', 'Supermart', 'withdrawal'],         // asset → expense
    ['Main Account', 'Brand New Shop', 'withdrawal'],    // asset → new name (new expense)
    ['Visa Card', 'Main Account', 'deposit'],            // liability → asset
    ['Visa Card', 'Car Loan', 'transfer'],        // liability → liability
    ['Visa Card', 'Supermart', 'withdrawal'],     // liability → expense
    ['Visa Card', 'Brand New Shop', 'withdrawal'],// liability → new name
    ['Employer', 'Main Account', 'deposit'],             // revenue → asset
    ['Employer', 'Visa Card', 'deposit'],         // revenue → liability
    ['New Sender', 'Main Account', 'deposit'],           // new name (new revenue) → asset
    ['New Sender', 'Car Loan', 'deposit'],        // new name → liability
    ['Employer', 'Supermart', null],              // revenue → expense: undecidable
    ['New Sender', 'Brand New Shop', null],       // new → new: undecidable
    ['Employer', 'Brand New Shop', null],         // revenue → new: undecidable
    ['New Sender', 'Supermart', null],            // new → expense: undecidable
  ] as const)('%s → %s = %s', (from, to, expected) => {
    expect(decideDirection(from, to, index)).toBe(expected);
  });

  it('matches names case-insensitively and trimmed', () => {
    expect(decideDirection('  main account ', 'SAVINGS ACCOUNT', index)).toBe('transfer');
  });

  it('is undecidable for a missing name, a cash account, or a name that is both asset and liability', () => {
    expect(decideDirection(null, 'Main Account', index)).toBeNull();
    expect(decideDirection('Main Account', null, index)).toBeNull();
    expect(decideDirection('Cash account', 'Main Account', index)).toBeNull();
    expect(decideDirection('Twin', 'Supermart', index)).toBeNull();
  });
});

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), '../db/migrations');
const TS = '2031-06-06T10:32:00+03:00';
const SMS = 'Transfer JOD 10.000 from 123*4567 to Someone';

function makeTestDb() {
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder });
  const now = Date.now();
  db.insert(banks).values({ slug: 'b', displayName: 'B', senderMatch: 'B', createdAt: now }).run();
  db.insert(settings).values({ id: 1, fireflyUrl: 'http://firefly.lan', fireflyToken: 't', updatedAt: now }).run();
  return db;
}
type Db = ReturnType<typeof makeTestDb>;

function insertType(db: Db, direction: (typeof schema.TYPE_DIRECTIONS)[number], extra: Partial<typeof messageTypes.$inferInsert> = {}) {
  const now = Date.now();
  return db.insert(messageTypes).values({
    bankSlug: 'b', name: `T ${direction}`, pattern: 'x', fieldMap: '{}',
    fromAccount: 'Main Account', toAccount: null, cardResolvesSide: 'none', direction,
    sampleSms: SMS, createdAt: now, updatedAt: now, ...extra,
  }).returning({ id: messageTypes.id }).all()[0].id;
}

function insertMsg(db: Db, typeId: number, extra: Partial<typeof messages.$inferInsert> = {}) {
  const now = Date.now();
  return db.insert(messages).values({
    bankSlug: 'b', smsTs: TS, receivedAt: now, smsBody: SMS, source: 'webhook',
    dedupKey: `k-${Math.random()}`, status: 'pending_review', typeId,
    extractedAmount: '10.000', extractedCurrency: 'JOD', extractedToAccount: 'Someone',
    createdAt: now, ...extra,
  }).returning({ id: messages.id }).all()[0].id;
}

// Routes the mocked fetch: GET accounts → ACCOUNTS (or a network error when
// down), POST transactions → success.
function mockFirefly(opts: { accountsDown?: boolean } = {}) {
  const f = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.includes('/api/v1/accounts')) {
      if (opts.accountsDown) throw new TypeError('fetch failed');
      return {
        ok: true, status: 200, statusText: 'OK',
        text: async () => JSON.stringify({ data: ACCOUNTS.map((a, i) => ({ id: String(i), attributes: { ...a, currency_code: 'JOD' } })) }),
      } as Response;
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ data: { id: 'ff-1' } }) } as Response;
  });
  vi.stubGlobal('fetch', f);
  return f;
}
const posts = (f: ReturnType<typeof mockFirefly>) => f.mock.calls.filter(([url]) => String(url).includes('/api/v1/transactions'));
const accountFetches = (f: ReturnType<typeof mockFirefly>) => f.mock.calls.filter(([url]) => String(url).includes('/api/v1/accounts'));
const postedBody = (f: ReturnType<typeof mockFirefly>) => JSON.parse((posts(f)[0][1] as RequestInit).body as string);

describe('posting a dynamic-direction row', () => {
  let db: Db;
  beforeEach(() => { db = makeTestDb(); clearAccountTypeCache(); });
  afterEach(() => vi.unstubAllGlobals());

  it('asset → new name posts a withdrawal', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'dynamic'));
    await approveMessage(id, { db });
    const tx = postedBody(f).transactions[0];
    expect(tx).toMatchObject({ type: 'withdrawal', source_name: 'Main Account', destination_name: 'Someone' });
  });

  it('asset → asset posts a transfer', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'dynamic'), { extractedToAccount: 'savings account' });
    await approveMessage(id, { db });
    expect(postedBody(f).transactions[0].type).toBe('transfer');
  });

  // #262 (owner decision): the accounts are still looked up, for the
  // your-account-wins id only; the override decides the direction.
  it('a row override wins over the rule', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'dynamic'), { direction: 'deposit' });
    await approveMessage(id, { db });
    expect(postedBody(f).transactions[0].type).toBe('deposit');
  });

  it('undecidable: Approve refuses with DirectionUndecidableError and posts nothing', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'dynamic', { fromAccount: 'New Sender' }));
    const err = await approveMessage(id, { db }).catch((e) => e);
    expect(err).toBeInstanceOf(DirectionUndecidableError);
    expect(err.message).toBe('Pick a direction for this message (Edit)');
    expect(posts(f)).toHaveLength(0);
    expect(db.select().from(messages).where(eq(messages.id, id)).get()!.status).toBe('pending_review');
  });

  it('auto-approve undecidable lands in pending_review without posting', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'dynamic', { fromAccount: 'New Sender', autoApprove: true }), { status: 'auto_approved' });
    await autoPostMessage(id, { db });
    expect(posts(f)).toHaveLength(0);
    expect(db.select().from(messages).where(eq(messages.id, id)).get()!.status).toBe('pending_review');
  });

  it('Firefly down while deciding: no post, recorded as post_failed with the unreachable error', async () => {
    const f = mockFirefly({ accountsDown: true });
    const id = insertMsg(db, insertType(db, 'dynamic'));
    const err = await approveMessage(id, { db }).catch((e) => e);
    expect(err).toBeInstanceOf(FireflyPostFailedError);
    expect(err.fireflyStatus).toBe(0);
    expect(posts(f)).toHaveLength(0);
    const row = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(row.status).toBe('post_failed');
    expect(row.fireflyPostError).toContain('Firefly unreachable');
  });
});

// Review finding 1: an asset account past Firefly's first accounts page must
// still count as an asset (else asset → asset would post as a withdrawal).
describe('accounts past the first page', () => {
  let db: Db;
  beforeEach(() => { db = makeTestDb(); clearAccountTypeCache(); });
  afterEach(() => vi.unstubAllGlobals());

  it('follows meta.pagination.total_pages and decides asset → asset as a transfer', async () => {
    const page = (accounts: { name: string; type: string }[], n: number) => ({
      ok: true, status: 200, statusText: 'OK',
      text: async () => JSON.stringify({
        data: accounts.map((a, i) => ({ id: `${n}-${i}`, attributes: { ...a, currency_code: 'JOD' } })),
        meta: { pagination: { total: 2, count: 1, per_page: 1, current_page: n, total_pages: 2 } },
      }),
    } as Response);
    const f = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.includes('/api/v1/accounts')) {
        return new URL(url).searchParams.get('page') === '2'
          ? page([{ name: 'Savings Account', type: 'asset' }], 2)
          : page([{ name: 'Main Account', type: 'asset' }], 1);
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ data: { id: 'ff-1' } }) } as Response;
    });
    vi.stubGlobal('fetch', f);
    const id = insertMsg(db, insertType(db, 'dynamic'), { extractedToAccount: 'Savings Account' });
    await approveMessage(id, { db });
    const tx = f.mock.calls.find(([url]) => String(url).includes('/api/v1/transactions'))!;
    expect(JSON.parse((tx[1] as RequestInit).body as string).transactions[0].type).toBe('transfer');
  });
});

// Review finding 3: bulk Send skips an undecidable row with a reason, not a failure.
describe('bulk approve with an undecidable dynamic row', () => {
  let db: Db;
  beforeEach(() => { db = makeTestDb(); clearAccountTypeCache(); });
  afterEach(() => vi.unstubAllGlobals());

  it('counts it as skipped (needs a direction) and posts nothing for it', async () => {
    const f = mockFirefly();
    const undecidable = insertMsg(db, insertType(db, 'dynamic', { fromAccount: 'New Sender' }));
    const decidable = insertMsg(db, insertType(db, 'dynamic', { name: 'T decidable' }));
    const result = await bulkApproveMessages({ db }, [undecidable, decidable]);
    expect(result).toEqual({ sent: 1, failed: 0, skipped: 1, skippedNeedsDirection: 1, skippedInProgress: 0 });
    expect(posts(f)).toHaveLength(1);
    expect(db.select().from(messages).where(eq(messages.id, undecidable)).get()!.status).toBe('pending_review');
  });
});

describe('fixed directions are unchanged', () => {
  let db: Db;
  beforeEach(() => { db = makeTestDb(); clearAccountTypeCache(); });
  afterEach(() => vi.unstubAllGlobals());

  // #262 (owner decision): fixed directions now look the accounts up too
  // (your-account-wins id on a name clash); with no clash the body is unchanged.
  it.each(['withdrawal', 'deposit', 'transfer'] as const)('%s posts the same payload', async (direction) => {
    const f = mockFirefly();
    // A stale row direction must be ignored on a fixed type.
    const id = insertMsg(db, insertType(db, direction, { toAccount: 'Savings Account' }), { direction: 'deposit' });
    await approveMessage(id, { db });
    expect(accountFetches(f)).toHaveLength(1);
    expect(postedBody(f)).toEqual({
      transactions: [{
        type: direction, date: TS, amount: '10.000', description: `T ${direction}`,
        source_name: 'Main Account', destination_name: 'Savings Account', currency_code: 'JOD',
      }],
    });
  });
});

describe('validateDirectionOverride', () => {
  let db: Db;
  beforeEach(() => { db = makeTestDb(); });

  it('accepts a direction or null on a dynamic row', () => {
    const id = insertMsg(db, insertType(db, 'dynamic'));
    expect(validateDirectionOverride(id, 'transfer', { db })).toBeNull();
    expect(validateDirectionOverride(id, null, { db })).toBeNull();
  });

  it('refuses a bad value, a fixed-type row, and an unknown id', () => {
    const dyn = insertMsg(db, insertType(db, 'dynamic'));
    expect(validateDirectionOverride(dyn, 'dynamic', { db })?.status).toBe(400);
    const fixed = insertMsg(db, insertType(db, 'withdrawal'));
    expect(validateDirectionOverride(fixed, 'deposit', { db })?.status).toBe(400);
    expect(validateDirectionOverride(9999, 'deposit', { db })?.status).toBe(404);
  });
});

describe('attachDecidedDirection', () => {
  let db: Db;
  beforeEach(() => { db = makeTestDb(); clearAccountTypeCache(); });
  afterEach(() => vi.unstubAllGlobals());

  const row = (r: Partial<Parameters<typeof attachDecidedDirection>[0][number]>) => ({
    source: 'webhook', direction: null, typeDirection: 'dynamic' as const, resolvedFrom: 'Main Account', resolvedTo: 'Someone', ...r,
  });

  it('labels template, dynamic and override rows with one accounts fetch', async () => {
    const f = mockFirefly();
    const out = await attachDecidedDirection([
      row({ typeDirection: 'deposit' }),
      row({}),
      row({ resolvedTo: 'Savings Account' }),
      row({ resolvedFrom: 'New Sender' }),
      row({ direction: 'transfer' }),
      row({ typeDirection: null, source: 'manual_tx', direction: 'withdrawal' }),
      row({ typeDirection: null }),
    ], db);
    expect(out.map((r) => [r.decidedDirection, r.directionSource])).toEqual([
      ['deposit', 'template'],
      ['withdrawal', 'dynamic'],
      ['transfer', 'dynamic'],
      [null, 'dynamic'],
      ['transfer', 'override'],
      ['withdrawal', 'template'],
      [null, 'template'],
    ]);
    expect(accountFetches(f)).toHaveLength(1);
  });

  it('fetches nothing when no row needs deciding, and gives null when Firefly is down', async () => {
    const f = mockFirefly({ accountsDown: true });
    await attachDecidedDirection([row({ typeDirection: 'withdrawal' }), row({ direction: 'deposit' })], db);
    expect(accountFetches(f)).toHaveLength(0);
    const [r] = await attachDecidedDirection([row({})], db);
    expect(r.decidedDirection).toBeNull();
  });

  // Review finding 2: Firefly down is not "undecidable" — the UI must not ask for a pick.
  it('marks rows directionUnknown when Firefly is down, and only then', async () => {
    mockFirefly({ accountsDown: true });
    const [down] = await attachDecidedDirection([row({})], db);
    expect(down).toMatchObject({ decidedDirection: null, directionSource: 'dynamic', directionUnknown: true });
    clearAccountTypeCache();
    mockFirefly();
    const [undecidable, decided] = await attachDecidedDirection([row({ resolvedFrom: 'New Sender' }), row({})], db);
    expect(undecidable).toMatchObject({ decidedDirection: null, directionUnknown: false });
    expect(decided).toMatchObject({ decidedDirection: 'withdrawal', directionUnknown: false });
  });

  // Review finding 5: a hanging Firefly must not hold the page load.
  it(`gives up on the accounts lookup after ${LIST_LOOKUP_TIMEOUT_MS} ms and marks rows unknown`, async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
      let out: Awaited<ReturnType<typeof attachDecidedDirection>> | undefined;
      const p = attachDecidedDirection([row({})], db).then((r) => { out = r; });
      await vi.advanceTimersByTimeAsync(LIST_LOOKUP_TIMEOUT_MS + 50);
      await Promise.race([p, new Promise((r) => setImmediate(r))]);
      expect(out?.[0]).toMatchObject({ decidedDirection: null, directionUnknown: true });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('moving a row to a different type clears its direction override', () => {
  let db: Db;
  beforeEach(() => { db = makeTestDb(); });
  afterEach(() => vi.unstubAllGlobals());

  const direction = (id: number) => db.select().from(messages).where(eq(messages.id, id)).get()!.direction;
  const matching = () => insertType(db, 'dynamic', {
    name: 'Matching', pattern: String.raw`Transfer (?<currency>[A-Z]{3}) (?<amount>[\d.]+)`,
    fieldMap: JSON.stringify({ currency: 'currency', amount: 'amount' }),
  });

  it('rematch, retriage and the triage sweep all drop it; a rematch to the same type keeps it', async () => {
    mockFirefly();
    const old = insertType(db, 'dynamic', { pattern: 'never matches' });
    const rematched = insertMsg(db, old, { direction: 'deposit' });
    const retriaged = insertMsg(db, null as unknown as number, { status: 'pending_triage', direction: 'deposit' });
    const swept = insertMsg(db, null as unknown as number, { status: 'pending_triage', direction: 'transfer' });
    const target = matching();

    retriageMessage(retriaged, target, { db });
    expect(rematchMessage(rematched, { db }).newTypeId).toBe(target);
    await reevaluatePendingTriage('b', { db });
    expect([direction(rematched), direction(retriaged), direction(swept)]).toEqual([null, null, null]);

    db.update(messages).set({ direction: 'deposit' }).where(eq(messages.id, rematched)).run();
    rematchMessage(rematched, { db });
    expect(direction(rematched)).toBe('deposit');
  });
});
