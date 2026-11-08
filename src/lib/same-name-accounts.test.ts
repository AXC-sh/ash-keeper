// #262 — same-name accounts across kinds (expense "X" + liability "X"): a
// side whose Firefly id is known (picked by hand, an alias target, or a
// name-only collision on a Dynamic row) posts source_id/destination_id beside
// the name, and Dynamic decides from that id's kind. Firefly is mocked.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { eq } from 'drizzle-orm';
import * as schema from '../db/schema.js';
import { banks, messageTypes, messages, settings, accountOverrides, cardAccounts } from '../db/schema.js';
import { decideDirection, indexAccountTypes, attachDecidedDirection, clearAccountTypeCache } from './dynamic-direction.js';
import { attachResolvedTo, resolveMessageAccounts, toResolutionRow } from './resolve-accounts.js';
import { approveMessage, editPostedMessage, validateManualAccountOverride, clearStalePickedIds, type EditableFields } from './actions.js';

// Placeholder names only (public repo).
const ACCOUNTS = [
  { id: '1', name: 'Placeholder Bank', type: 'asset' },
  { id: '11', name: 'Placeholder Person', type: 'expense' },
  { id: '12', name: 'Placeholder Person', type: 'liabilities' },
  { id: '20', name: 'Placeholder Loan', type: 'liabilities' },
  // #262 M3 — an asset with an expense and a revenue twin.
  { id: '2', name: 'Placeholder Twin', type: 'asset' },
  { id: '31', name: 'Placeholder Twin', type: 'expense' },
  { id: '32', name: 'Placeholder Twin', type: 'revenue' },
];
const TWIN_ASSET = 2;
const TWIN_EXPENSE = 31;
const PERSON_EXPENSE = 11;
const PERSON_LIABILITY = 12;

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
    fromAccount: 'Placeholder Bank', toAccount: null, cardResolvesSide: 'none', direction,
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

// GET accounts → ACCOUNTS; GET a group → one journal; POST/PUT transactions → ok.
function mockFirefly(opts: { accountsDown?: boolean } = {}) {
  const f = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.includes('/api/v1/accounts')) {
      if (opts.accountsDown) throw new TypeError('fetch failed');
      return { ok: true, status: 200, statusText: 'OK', text: async () => JSON.stringify({ data: ACCOUNTS.map(({ id, ...a }) => ({ id, attributes: { ...a, currency_code: 'JOD' } })) }) } as Response;
    }
    const body = JSON.stringify({ data: { id: 'ff-1', attributes: { transactions: [{ transaction_journal_id: '5', order: 0 }] } } });
    return { ok: true, status: 200, statusText: 'OK', text: async () => body, json: async () => JSON.parse(body) } as Response;
  });
  vi.stubGlobal('fetch', f);
  return f;
}
const sent = (f: ReturnType<typeof mockFirefly>, method: string) => f.mock.calls
  .filter(([url, init]) => String(url).includes('/api/v1/transactions') && (init?.method ?? 'GET') === method)
  .map(([, init]) => JSON.parse((init as RequestInit).body as string));
const accountFetches = (f: ReturnType<typeof mockFirefly>) => f.mock.calls.filter(([url]) => String(url).includes('/api/v1/accounts'));

describe('decideDirection uses a known id\'s kind', () => {
  const index = indexAccountTypes(ACCOUNTS);
  it('a picked expense as From → liability is a deposit (by name it would read as liability → liability, a transfer)', () => {
    expect(decideDirection('Placeholder Person', 'Placeholder Loan', index)).toBe('transfer');
    expect(decideDirection('Placeholder Person', 'Placeholder Loan', index, { from: PERSON_EXPENSE })).toBe('deposit');
    expect(decideDirection('Placeholder Person', 'Placeholder Loan', index, { from: PERSON_LIABILITY })).toBe('transfer');
  });
});

describe('posting with a picked id', () => {
  let db: Db;
  beforeEach(() => { db = makeTestDb(); clearAccountTypeCache(); });
  afterEach(() => vi.unstubAllGlobals());

  it('fixed withdrawal: picked liability To posts destination_id beside the name', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'withdrawal'), { manualToAccount: 'Placeholder Person', manualToAccountId: PERSON_LIABILITY });
    await approveMessage(id, { db });
    expect(sent(f, 'POST')[0].transactions[0]).toMatchObject({
      type: 'withdrawal', source_name: 'Placeholder Bank', destination_name: 'Placeholder Person', destination_id: '12',
    });
    expect(sent(f, 'POST')[0].transactions[0].source_id).toBeUndefined();
  });

  it('picking the expense instead sends the expense id', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'withdrawal'), { manualToAccount: 'Placeholder Person', manualToAccountId: PERSON_EXPENSE });
    await approveMessage(id, { db });
    expect(sent(f, 'POST')[0].transactions[0].destination_id).toBe('11');
  });

  it('Dynamic: bank → picked liability is a withdrawal to the liability id', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'dynamic'), { manualToAccount: 'Placeholder Person', manualToAccountId: PERSON_LIABILITY });
    await approveMessage(id, { db });
    expect(sent(f, 'POST')[0].transactions[0]).toMatchObject({ type: 'withdrawal', destination_name: 'Placeholder Person', destination_id: '12' });
  });

  it('Dynamic: picked liability → bank is a deposit from the liability id', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'dynamic'), {
      manualFromAccount: 'Placeholder Person', manualFromAccountId: PERSON_LIABILITY, manualToAccount: 'Placeholder Bank',
    });
    await approveMessage(id, { db });
    expect(sent(f, 'POST')[0].transactions[0]).toMatchObject({ type: 'deposit', source_name: 'Placeholder Person', source_id: '12', destination_name: 'Placeholder Bank' });
  });

  it('an alias whose target was picked with an id posts that id', async () => {
    const f = mockFirefly();
    db.insert(accountOverrides).values({ originalAccountName: 'Someone', overrideAccountName: 'Placeholder Person', overrideAccountId: PERSON_LIABILITY, createdAt: Date.now() }).run();
    const id = insertMsg(db, insertType(db, 'withdrawal'));
    await approveMessage(id, { db });
    expect(sent(f, 'POST')[0].transactions[0]).toMatchObject({ destination_name: 'Placeholder Person', destination_id: '12' });
  });

  it('an alias without an id replaces a picked id (the name changed)', () => {
    const type = db.select().from(messageTypes).where(eq(messageTypes.id, insertType(db, 'withdrawal'))).get()!;
    const msg = db.select().from(messages).where(eq(messages.id, insertMsg(db, type.id, { manualToAccount: 'Placeholder Person', manualToAccountId: PERSON_LIABILITY }))).get()!;
    const r = resolveMessageAccounts(toResolutionRow(msg, type), [], [{ id: 1, originalAccountName: 'Placeholder Person', overrideAccountName: 'Other Name' }]);
    expect(r).toMatchObject({ destination: 'Other Name', destinationId: null });
  });

  it('Dynamic, name-only collision: YOUR account wins — posts the liability id', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'dynamic', { toAccount: 'Placeholder Person' }), { extractedToAccount: null });
    await approveMessage(id, { db });
    expect(sent(f, 'POST')[0].transactions[0]).toMatchObject({ type: 'withdrawal', destination_name: 'Placeholder Person', destination_id: '12' });
  });

  it('edit-posted PUT carries the picked id too', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'withdrawal'), { status: 'approved', fireflyTransactionId: 'ff-1' });
    await editPostedMessage(id, { manualToAccount: 'Placeholder Person', manualToAccountId: PERSON_LIABILITY }, { db });
    expect(sent(f, 'PUT')[0].transactions[0]).toMatchObject({ destination_name: 'Placeholder Person', destination_id: '12' });
  });
});

describe('unique names post exactly as before (pinned)', () => {
  let db: Db;
  beforeEach(() => { db = makeTestDb(); clearAccountTypeCache(); });
  afterEach(() => vi.unstubAllGlobals());

  it.each(['withdrawal', 'dynamic'] as const)('%s with unique names: no id keys, same body', async (direction) => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, direction, { toAccount: 'Placeholder Loan' }));
    await approveMessage(id, { db });
    expect(JSON.stringify(sent(f, 'POST')[0])).toBe(JSON.stringify({
      transactions: [{
        type: 'withdrawal', date: TS, amount: '10.000', description: `T ${direction}`,
        source_name: 'Placeholder Bank', destination_name: 'Placeholder Loan', currency_code: 'JOD',
      }],
    }));
  });

  // M3: picked ids are checked against the account list too (one cached fetch).
  it('both picked: both ids sent', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'withdrawal'), {
      manualFromAccount: 'Placeholder Bank', manualFromAccountId: 1, manualToAccount: 'Placeholder Person', manualToAccountId: PERSON_LIABILITY,
    });
    await approveMessage(id, { db });
    expect(sent(f, 'POST')[0].transactions[0]).toMatchObject({ source_id: '1', destination_id: '12' });
  });
});

// #262 option B (owner decision): fixed directions look the accounts up too.
describe('fixed direction, name-only collision', () => {
  let db: Db;
  beforeEach(() => { db = makeTestDb(); clearAccountTypeCache(); });
  afterEach(() => vi.unstubAllGlobals());

  it('withdrawal: YOUR account wins — posts the liability id (Firefly takes a liability as a withdrawal destination)', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'withdrawal', { toAccount: 'Placeholder Person' }), { extractedToAccount: null });
    await approveMessage(id, { db });
    expect(sent(f, 'POST')[0].transactions[0]).toMatchObject({ type: 'withdrawal', destination_name: 'Placeholder Person', destination_id: '12' });
    expect(accountFetches(f)).toHaveLength(1);
  });

  // M3: Firefly's source_dests allows an asset → liability transfer to no one.
  it('transfer from an asset: a liability twin posts by name, no id', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'transfer', { toAccount: 'Placeholder Person' }), { extractedToAccount: null });
    await approveMessage(id, { db });
    const tx = sent(f, 'POST')[0].transactions[0];
    expect(tx).toMatchObject({ type: 'transfer', destination_name: 'Placeholder Person' });
    expect(tx.destination_id).toBeUndefined();
  });

  it('deposit: a clashing From posts the liability id', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'deposit', { fromAccount: 'Placeholder Person', toAccount: 'Placeholder Bank' }), { extractedToAccount: null });
    await approveMessage(id, { db });
    expect(sent(f, 'POST')[0].transactions[0]).toMatchObject({ source_name: 'Placeholder Person', source_id: '12' });
  });

  it('accounts list unreachable: posts by name exactly as before, not blocked', async () => {
    const f = mockFirefly({ accountsDown: true });
    const id = insertMsg(db, insertType(db, 'withdrawal', { toAccount: 'Placeholder Person' }), { extractedToAccount: null });
    await approveMessage(id, { db });
    expect(db.select().from(messages).where(eq(messages.id, id)).get()!.status).toBe('approved');
    expect(JSON.stringify(sent(f, 'POST')[0])).toBe(JSON.stringify({
      transactions: [{
        type: 'withdrawal', date: TS, amount: '10.000', description: 'T withdrawal',
        source_name: 'Placeholder Bank', destination_name: 'Placeholder Person', currency_code: 'JOD',
      }],
    }));
  });
});

describe('list pages: resolvedToId feeds the Dynamic decision', () => {
  let db: Db;
  beforeEach(() => { db = makeTestDb(); clearAccountTypeCache(); });
  afterEach(() => vi.unstubAllGlobals());

  it('a picked expense From → liability shows deposit, not transfer', async () => {
    mockFirefly();
    const row = {
      source: 'webhook', direction: null, typeDirection: 'dynamic' as const,
      bankSlug: 'b', extractedCard: null, extractedFromAccount: null, extractedToAccount: null,
      typeFromAccount: null, typeToAccount: 'Placeholder Loan', typeCardResolvesSide: 'none' as const,
      typeFromAccountMappingId: null, typeToAccountMappingId: null,
      manualFromAccount: 'Placeholder Person', manualFromAccountMappingId: null, manualFromAccountId: PERSON_EXPENSE,
      manualToAccount: null, manualToAccountMappingId: null, manualToAccountId: null,
      resolvedFrom: 'Placeholder Person', resolvedFromId: PERSON_EXPENSE,
    };
    const [withTo] = attachResolvedTo([row], [], []);
    const [out] = await attachDecidedDirection([withTo], db);
    expect(out.decidedDirection).toBe('deposit');
    expect(withTo.resolvedToId).toBeNull();
  });
});

describe('edit fields: a picked id travels only with its name', () => {
  let db: Db;
  beforeEach(() => { db = makeTestDb(); });

  it('a name sent without its id clears a stored id', () => {
    const fields: EditableFields = { manualToAccount: 'Typed Name' };
    clearStalePickedIds(fields);
    expect(fields).toEqual({ manualToAccount: 'Typed Name', manualToAccountId: null });
  });

  it('an id without a name is refused', () => {
    const id = insertMsg(db, insertType(db, 'withdrawal'));
    expect(validateManualAccountOverride(id, { manualToAccountId: PERSON_LIABILITY }, { db })?.status).toBe(400);
    expect(validateManualAccountOverride(id, { manualToAccount: 'Placeholder Person', manualToAccountId: PERSON_LIABILITY }, { db })).toBeNull();
  });
});

// #262 M3 — an id goes out only where Firefly accepts that account's kind on
// that side for the type (config/firefly.php source_dests); a looked-up id of
// the wrong kind is dropped (name only, as before #262), a picked one stops the post.
describe('M3: ids only where Firefly accepts the kind', () => {
  let db: Db;
  beforeEach(() => { db = makeTestDb(); clearAccountTypeCache(); });
  afterEach(() => vi.unstubAllGlobals());

  const tx0 = (f: ReturnType<typeof mockFirefly>) => sent(f, 'POST')[0].transactions[0];
  const row = (id: number) => db.select().from(messages).where(eq(messages.id, id)).get()!;

  it('withdrawal: an asset twin on the destination posts by name (no asset id)', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'withdrawal', { toAccount: 'Placeholder Twin' }), { extractedToAccount: null });
    await approveMessage(id, { db });
    expect(tx0(f)).toMatchObject({ type: 'withdrawal', destination_name: 'Placeholder Twin' });
    expect(tx0(f).destination_id).toBeUndefined();
  });

  it('deposit: an asset twin on the source posts by name (no asset id)', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'deposit', { fromAccount: 'Placeholder Twin', toAccount: 'Placeholder Bank' }), { extractedToAccount: null });
    await approveMessage(id, { db });
    expect(tx0(f)).toMatchObject({ type: 'deposit', source_name: 'Placeholder Twin' });
    expect(tx0(f).source_id).toBeUndefined();
  });

  it('withdrawal: an asset twin on the source still posts its id (an asset is a valid source)', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'withdrawal', { fromAccount: 'Placeholder Twin', toAccount: 'Placeholder Loan' }), { extractedToAccount: null });
    await approveMessage(id, { db });
    expect(tx0(f)).toMatchObject({ source_name: 'Placeholder Twin', source_id: '2' });
  });

  it('Dynamic with a withdrawal override: an asset twin on the destination posts by name', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'dynamic', { toAccount: 'Placeholder Twin' }), { extractedToAccount: null, direction: 'withdrawal' });
    await approveMessage(id, { db });
    expect(tx0(f)).toMatchObject({ type: 'withdrawal', destination_name: 'Placeholder Twin' });
    expect(tx0(f).destination_id).toBeUndefined();
  });

  it('a hand-picked asset on a withdrawal destination is stopped before posting with a clear error', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'withdrawal'), { manualToAccount: 'Placeholder Twin', manualToAccountId: TWIN_ASSET });
    await expect(approveMessage(id, { db })).rejects.toThrow(/To "Placeholder Twin" is an asset account in Firefly; a withdrawal from an asset account can't go to one/);
    expect(sent(f, 'POST')).toHaveLength(0);
    expect(row(id)).toMatchObject({ status: 'post_failed', fireflyRequestPayload: null });
  });

  it('a picked expense as a Dynamic From (→ deposit) is stopped: a deposit source can\'t be an expense', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'dynamic', { fromAccount: null, toAccount: 'Placeholder Bank' }), {
      extractedToAccount: null, manualFromAccount: 'Placeholder Twin', manualFromAccountId: TWIN_EXPENSE,
    });
    await expect(approveMessage(id, { db })).rejects.toThrow(/From "Placeholder Twin" is an expense account in Firefly; a deposit can't come from one/);
    expect(sent(f, 'POST')).toHaveLength(0);
  });

  it('an alias whose target id is an asset is stopped on a withdrawal destination', async () => {
    const f = mockFirefly();
    db.insert(accountOverrides).values({ originalAccountName: 'Someone', overrideAccountName: 'Placeholder Twin', overrideAccountId: TWIN_ASSET, createdAt: Date.now() }).run();
    const id = insertMsg(db, insertType(db, 'withdrawal'));
    await expect(approveMessage(id, { db })).rejects.toThrow(/To "Placeholder Twin" is an asset account/);
    expect(sent(f, 'POST')).toHaveLength(0);
  });
});

// Owner chose: the TypeBuilder From/To and the Settings card mappings store the
// picked id; it rides with its name through the tiers like a tier-0 pick.
describe('template and card-mapping ids reach the payload', () => {
  let db: Db;
  beforeEach(() => { db = makeTestDb(); clearAccountTypeCache(); });
  afterEach(() => vi.unstubAllGlobals());

  const mapping = (v: Partial<typeof cardAccounts.$inferInsert>) => db.insert(cardAccounts)
    .values({ bankSlug: 'b', kind: 'account', identifier: `m-${Math.random()}`, createdAt: Date.now(), ...v })
    .returning({ id: cardAccounts.id }).all()[0].id;

  it('the type\'s picked To id (the expense, not the liability twin) is posted', async () => {
    const f = mockFirefly();
    const id = insertMsg(db, insertType(db, 'withdrawal', { toAccount: 'Placeholder Person', toAccountId: PERSON_EXPENSE }), { extractedToAccount: null });
    await approveMessage(id, { db });
    expect(sent(f, 'POST')[0].transactions[0]).toMatchObject({ destination_name: 'Placeholder Person', destination_id: '11' });
  });

  it('a card mapping\'s picked id posts as the source', async () => {
    const f = mockFirefly();
    mapping({ kind: 'card', identifier: '4321', accountName: 'Placeholder Bank', accountId: 1 });
    const id = insertMsg(db, insertType(db, 'withdrawal', { fromAccount: null, toAccount: 'Placeholder Loan', cardResolvesSide: 'source' }), { extractedCard: '4321', extractedToAccount: null });
    await approveMessage(id, { db });
    expect(sent(f, 'POST')[0].transactions[0]).toMatchObject({ source_name: 'Placeholder Bank', source_id: '1' });
  });

  it('a chained card mapping posts its final row\'s id; so does the type\'s static mapping reference', async () => {
    const f = mockFirefly();
    const final = mapping({ accountName: 'Placeholder Bank', accountId: 1 });
    mapping({ kind: 'card', identifier: '4321', targetMappingId: final });
    const viaCard = insertMsg(db, insertType(db, 'withdrawal', { fromAccount: null, toAccount: 'Placeholder Loan', cardResolvesSide: 'source' }), { extractedCard: '4321', extractedToAccount: null });
    const viaStatic = insertMsg(db, insertType(db, 'withdrawal', { fromAccount: null, fromAccountMappingId: final, toAccount: 'Placeholder Loan' }), { extractedToAccount: null });
    await approveMessage(viaCard, { db });
    await approveMessage(viaStatic, { db });
    expect(sent(f, 'POST').map((b) => b.transactions[0].source_id)).toEqual(['1', '1']);
  });
});

// #262 S1 — re-pushing a row posted by name before #262 must not move it.
describe('S1: edit re-push of a row posted by name', () => {
  let db: Db;
  beforeEach(() => { db = makeTestDb(); clearAccountTypeCache(); });
  afterEach(() => vi.unstubAllGlobals());

  const posted = (payloadTx: Record<string, string>) => insertMsg(db, insertType(db, 'withdrawal', { toAccount: 'Placeholder Person' }), {
    extractedToAccount: null, status: 'approved', fireflyTransactionId: 'ff-1',
    fireflyRequestPayload: JSON.stringify({ transactions: [{ type: 'withdrawal', source_name: 'Placeholder Bank', ...payloadTx }] }),
  });

  it('a note-only edit sends no new id for a side posted by name', async () => {
    const f = mockFirefly();
    const id = posted({ destination_name: 'Placeholder Person' });
    await editPostedMessage(id, { customNote: 'note' }, { db });
    const tx = sent(f, 'PUT')[0].transactions[0];
    expect(tx).toMatchObject({ destination_name: 'Placeholder Person', notes: 'note' });
    expect(tx.destination_id).toBeUndefined();
  });

  it('a side last posted with its id keeps sending it', async () => {
    const f = mockFirefly();
    const id = posted({ destination_name: 'Placeholder Person', destination_id: '12' });
    await editPostedMessage(id, { customNote: 'note' }, { db });
    expect(sent(f, 'PUT')[0].transactions[0].destination_id).toBe('12');
  });

  it('a side whose name changed follows the normal rules', async () => {
    const f = mockFirefly();
    const id = posted({ destination_name: 'Someone Else' });
    await editPostedMessage(id, { customNote: 'note' }, { db });
    expect(sent(f, 'PUT')[0].transactions[0].destination_id).toBe('12');
  });
});
