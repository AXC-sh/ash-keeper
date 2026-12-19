// #278 — route tests for Rules (/api/rules…): CRUD, SMS names, tag lines,
// auto approve, the empty-Rule auto-delete (Q7), retro-apply and the
// message-type cascades. Ported from the retired auto-tag-rules and
// auto-approve-rules route tests. Scratch DB via DATABASE_PATH, set before the
// db module is imported, so the real dev DB is never touched.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';

let dbModule: typeof import('../../../db/index.js');
let schema: typeof import('../../../db/schema.js');
let actions: typeof import('../../../lib/actions.js');
let fx: typeof import('../../../lib/test-rules.js');
let indexRoute: typeof import('./index.js');
let idRoute: typeof import('./[id].js');
let matchesRoute: typeof import('./[id]/matches.js');
let matchRoute: typeof import('./[id]/matches/[matchId].js');
let linesRoute: typeof import('./[id]/tag-lines.js');
let lineRoute: typeof import('./[id]/tag-lines/[lineId].js');
let applyRoute: typeof import('./apply.js');
let applyPostedRoute: typeof import('./apply-posted.js');
let waitingRoute: typeof import('./[id]/apply-waiting.js');
let typeRoute: typeof import('../message-types/[id].js');
let seenRoute: typeof import('./seen-names.js');
let scratchDir: string;

// Astro handlers only read the fields each route uses.
const ctx = (c: Record<string, unknown>) => c as never;
const req = (method: string, body?: unknown) =>
  new Request('http://localhost/api/rules', { method, ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) });

beforeAll(async () => {
  scratchDir = mkdtempSync(join(tmpdir(), 'ashkeeper-rules-test-'));
  process.env.DATABASE_PATH = join(scratchDir, 'test.sqlite');
  dbModule = await import('../../../db/index.js');
  schema = await import('../../../db/schema.js');
  actions = await import('../../../lib/actions.js');
  fx = await import('../../../lib/test-rules.js');
  indexRoute = await import('./index.js');
  idRoute = await import('./[id].js');
  matchesRoute = await import('./[id]/matches.js');
  matchRoute = await import('./[id]/matches/[matchId].js');
  linesRoute = await import('./[id]/tag-lines.js');
  lineRoute = await import('./[id]/tag-lines/[lineId].js');
  applyRoute = await import('./apply.js');
  applyPostedRoute = await import('./apply-posted.js');
  waitingRoute = await import('./[id]/apply-waiting.js');
  typeRoute = await import('../message-types/[id].js');
  seenRoute = await import('./seen-names.js');
});

afterAll(() => rmSync(scratchDir, { recursive: true, force: true }));

let typeId: number;
let otherTypeId: number;

beforeEach(() => {
  const { db } = dbModule;
  db.delete(schema.messages).run();
  db.delete(schema.rules).run();
  db.delete(schema.dynamicTokens).run();
  db.delete(schema.cardAccounts).run();
  db.delete(schema.messageTypes).run();
  db.delete(schema.settings).run();
  db.delete(schema.banks).run();
  db.insert(schema.banks).values({ slug: 'example-bank', displayName: 'Example Bank', senderMatch: 'x', createdAt: 1 }).run();
  db.insert(schema.banks).values({ slug: 'cliq', displayName: 'CliQ', senderMatch: 'y', createdAt: 1 }).run();
  typeId = insertType('example-bank', 'Main Card Tx');
  otherTypeId = insertType('cliq', 'Cliq Tx');
});

function insertType(bankSlug: string, name: string): number {
  return dbModule.db.insert(schema.messageTypes).values({
    bankSlug, name, pattern: 'x', fieldMap: '{}',
    fromAccount: 'Main Card', toAccount: 'Fooddash', cardResolvesSide: 'none',
    direction: 'withdrawal', autoApprove: false, sampleSms: 's', createdAt: 1, updatedAt: 1,
  }).returning({ id: schema.messageTypes.id }).get().id;
}

// A tag line on the Rule named by toAccount (default Fooddash).
function insertLine(over: { messageTypeId?: number; fromAccount?: string | null; toAccount?: string; category?: string | null; tags?: string | null } = {}) {
  const { db } = dbModule;
  const id = fx.addTagLine(db, {
    messageTypeId: typeId, fromAccount: 'Main Card', toAccount: 'Fooddash', category: '🍽️ Takeout', tags: null, ...over,
  });
  return db.select().from(schema.ruleTagLines).where(eq(schema.ruleTagLines.id, id)).get()!;
}

function insertMessage(over: Record<string, unknown> = {}) {
  return dbModule.db.insert(schema.messages).values({
    bankSlug: 'example-bank', smsTs: '2031-06-01T10:00:00+03:00', receivedAt: 1,
    smsBody: 'sms', source: 'webhook', dedupKey: `key-${Math.random()}`,
    status: 'pending_review', typeId, createdAt: 1, ...over,
  } as typeof schema.messages.$inferInsert).returning().get();
}

const ruleCount = () => dbModule.db.select().from(schema.rules).all().length;
const create = (body: unknown) => indexRoute.POST(ctx({ request: req('POST', body) }));
const putRule = (id: number, body: unknown) => idRoute.PUT(ctx({ params: { id: String(id) }, request: req('PUT', body) }));
const addLine = (ruleId: number, body: unknown) => linesRoute.POST(ctx({ params: { id: String(ruleId) }, request: req('POST', body) }));
const putLine = (ruleId: number, lineId: number, body: unknown) =>
  lineRoute.PUT(ctx({ params: { id: String(ruleId), lineId: String(lineId) }, request: req('PUT', body) }));
const delLine = (ruleId: number, lineId: number) => lineRoute.DELETE(ctx({ params: { id: String(ruleId), lineId: String(lineId) } }));
const addMatch = (ruleId: number, smsName: string) => matchesRoute.POST(ctx({ params: { id: String(ruleId) }, request: req('POST', { smsName }) }));
const delMatch = (ruleId: number, matchId: number) => matchRoute.DELETE(ctx({ params: { id: String(ruleId), matchId: String(matchId) } }));
const apply = (body?: unknown) => applyRoute.POST(ctx({ request: req('POST', body) }));

describe('GET /api/rules/seen-names', () => {
  it('lists the SMS From/To names once each, trimmed and sorted, skipping blanks', async () => {
    insertMessage({ extractedToAccount: 'SHOP 12', extractedFromAccount: 'Main Card' });
    insertMessage({ extractedToAccount: ' SHOP 12 ', extractedFromAccount: null });
    insertMessage({ extractedToAccount: '  ', extractedFromAccount: 'Another Shop' });
    const res = await seenRoute.GET(ctx({}));
    expect(await res.json()).toEqual(['Another Shop', 'Main Card', 'SHOP 12']);
  });
});

describe('GET /api/rules', () => {
  it('lists Rules by name with their SMS names, tag lines, computed kind; myAccount null without Firefly', async () => {
    const { db } = dbModule;
    const line = insertLine({ toAccount: 'Shop', tags: JSON.stringify(['a']) });
    const { matchId } = fx.addAlias(db, 'SHOP 12', 'Shop');
    fx.addAlias(db, 'X', 'Abboud');
    const list = await (await indexRoute.GET(ctx({ url: new URL('http://localhost/api/rules') }))).json();
    expect(list.map((r: { accountName: string }) => r.accountName)).toEqual(['Abboud', 'Shop']);
    expect(list[1]).toMatchObject({
      matches: [{ id: matchId, smsName: 'SHOP 12', isPattern: false }],
      tagLines: [{ id: line.id, messageTypeId: typeId, typeName: 'Main Card Tx', bankSlug: 'example-bank', fromAccount: 'Main Card', tags: ['a'] }],
      kind: { alias: true, tag: true, approve: false },
      myAccount: null,
    });
  });
});

// #280 — Review's useAutoApproveAliasIds needs no myAccount: ?myAccount=0 never waits on Firefly.
describe('GET /api/rules?myAccount=0', () => {
  it('skips the Firefly account lookup', async () => {
    const { db } = dbModule;
    const { clearAccountTypeCache } = await import('../../../lib/dynamic-direction.js');
    clearAccountTypeCache();
    db.insert(schema.settings).values({ id: 1, fireflyUrl: 'http://firefly.test', fireflyToken: 'tok', updatedAt: 1 }).run();
    fx.setAutoApprove(db, 'Shop', null);
    const f = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', f);
    try {
      const list = await (await indexRoute.GET(ctx({ url: new URL('http://localhost/api/rules?myAccount=0') }))).json();
      expect(list).toMatchObject([{ accountName: 'Shop', autoApprove: true, myAccount: null }]);
      expect(f).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('POST /api/rules', () => {
  it('creates a Rule with SMS names, tag lines and approve in one go', async () => {
    const res = await create({
      accountName: ' Shop ', accountId: 7, matches: ['SHOP 1', ' SHOP 1 ', 'SHOP 2'],
      tagLines: [{ messageTypeId: typeId, category: 'Food' }, { messageTypeId: typeId, fromAccount: 'Main Card', tags: ['x'] }],
      autoApprove: true, autoApproveMaxAmount: '5.000',
    });
    expect(res.status).toBe(201);
    const row = await res.json();
    expect(row).toMatchObject({ accountName: 'Shop', accountId: 7, autoApprove: true, autoApproveMaxAmount: '5.000', waitingCount: 0 });
    expect(row.matches.map((m: { smsName: string }) => m.smsName)).toEqual(['SHOP 1', 'SHOP 2']);
    expect(row.tagLines.map((l: { fromAccount: string | null }) => l.fromAccount)).toEqual([null, 'Main Card']);
  });

  // Q7 — "Empty cards disappear on their own": none are created either.
  it('400s on a Rule with nothing in it, writing nothing', async () => {
    const res = await create({ accountName: 'Shop', autoApprove: false });
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('A Rule needs an SMS name, a tag line or auto approve');
    expect(ruleCount()).toBe(0);
  });

  it('409s on a taken name or SMS name, 404s on an unknown type, 400s on bad input — all text/plain', async () => {
    fx.addAlias(dbModule.db, 'SHOP 1', 'Shop');
    const taken = await create({ accountName: 'Shop', autoApprove: true });
    expect(taken.status).toBe(409);
    expect(taken.headers.get('Content-Type')).not.toMatch(/json/);
    const owned = await create({ accountName: 'Other', matches: ['SHOP 1'] });
    expect(owned.status).toBe(409);
    expect(await owned.text()).toBe('SMS name "SHOP 1" already belongs to Rule "Shop"');
    expect((await create({ accountName: 'Other', tagLines: [{ messageTypeId: 99999, category: 'c' }] })).status).toBe(404);
    expect((await create({ accountName: 'Other', tagLines: [{ messageTypeId: typeId }] })).status).toBe(400);
    expect((await create({ accountName: 'Other', autoApprove: true, autoApproveMaxAmount: '1,000' })).status).toBe(400);
    expect((await create({ accountName: '  ', autoApprove: true })).status).toBe(400);
    expect((await indexRoute.POST(ctx({ request: req('POST', 'not json') }))).status).toBe(400);
    expect(ruleCount()).toBe(1);
  });
});

describe('PUT /api/rules/[id]', () => {
  it('updates the cap and on/off; a new name clears the old Firefly id; 409 on a taken name', async () => {
    const { db } = dbModule;
    const id = fx.addAlias(db, 'SHOP 1', 'Shop', 9).ruleId;
    fx.addAlias(db, 'X', 'Taken');
    expect(await (await putRule(id, { autoApprove: true, autoApproveMaxAmount: '20' })).json())
      .toMatchObject({ autoApprove: true, autoApproveMaxAmount: '20', accountId: 9 });
    expect(await (await putRule(id, { accountName: 'Shop Two' })).json()).toMatchObject({ accountName: 'Shop Two', accountId: null });
    expect((await putRule(id, { accountName: 'Taken' })).status).toBe(409);
    expect((await putRule(id, { autoApproveMaxAmount: '-3' })).status).toBe(400);
    expect((await putRule(id, {})).status).toBe(400);
    expect((await putRule(99999, { autoApprove: true })).status).toBe(404);
  });

  // #280 — the wizard joining an existing Rule: SMS names, tag lines and approve in one call, all or nothing.
  it('adds SMS names and tag lines with approve in one go', async () => {
    const { db } = dbModule;
    const id = fx.addAlias(db, 'SHOP 1', 'Shop').ruleId;
    const res = await putRule(id, {
      matches: ['SHOP 2'], tagLines: [{ messageTypeId: typeId, category: 'Food' }], autoApprove: true, autoApproveMaxAmount: '5',
    });
    expect(res.status).toBe(200);
    const row = await res.json();
    expect(row).toMatchObject({ autoApprove: true, autoApproveMaxAmount: '5' });
    expect(row.matches.map((m: { smsName: string }) => m.smsName)).toEqual(['SHOP 1', 'SHOP 2']);
    expect(row.tagLines.map((l: { category: string | null }) => l.category)).toEqual(['Food']);
  });

  it('a refused SMS name or tag line saves nothing of the call', async () => {
    const { db } = dbModule;
    const id = fx.addAlias(db, 'SHOP 1', 'Shop').ruleId;
    fx.addAlias(db, 'TAKEN', 'Other');
    insertLine({ toAccount: 'Shop', fromAccount: null });
    const before = await (await indexRoute.GET(ctx({ url: new URL('http://localhost/api/rules') }))).json();
    const lineClash = await putRule(id, { matches: ['SHOP 2'], tagLines: [{ messageTypeId: typeId, category: 'Food' }], autoApprove: true });
    expect(lineClash.status).toBe(409);
    expect(await lineClash.text()).toBe('This Rule already has a tag line for that message type and From');
    const nameClash = await putRule(id, { matches: ['TAKEN'], tagLines: [{ messageTypeId: otherTypeId, category: 'Food' }], autoApprove: true });
    expect(nameClash.status).toBe(409);
    expect(await nameClash.text()).toBe('SMS name "TAKEN" already belongs to Rule "Other"');
    expect((await putRule(id, { matches: 'SHOP 2' })).status).toBe(400);
    expect(await (await indexRoute.GET(ctx({ url: new URL('http://localhost/api/rules') }))).json()).toEqual(before);
  });

  // Q7 — turning approve off on a Rule that only approved deletes it.
  it('approve off on a Rule with no SMS names or tag lines deletes it', async () => {
    const { db } = dbModule;
    const id = fx.setAutoApprove(db, 'Shop', null);
    const res = await putRule(id, { autoApprove: false });
    expect(await res.json()).toEqual({ deleted: true });
    expect(ruleCount()).toBe(0);
  });
});

describe('DELETE /api/rules/[id]', () => {
  it('approved rows lose the Rule id but keep status and Firefly id; unposted post_failed go to Review; SSE per row', async () => {
    const { db } = dbModule;
    const { sseEmitter } = await import('../../../lib/sse.js');
    const id = fx.setAutoApprove(db, 'Shop', null);
    fx.addAlias(db, 'SHOP 1', 'Shop');
    insertLine({ toAccount: 'Shop' });
    const failed = insertMessage({
      status: 'post_failed', autoApproveRuleId: id, extractedAmount: '12.500',
      fireflyPostError: 'Firefly unreachable', fireflyRequestPayload: '{}', fireflyResponseStatus: 500, fireflyResponseBody: 'err',
    });
    const posted = insertMessage({ status: 'auto_approved', autoApproveRuleId: id, fireflyTransactionId: 'ff-7' });
    const edited = insertMessage({ status: 'approved', autoApproveRuleId: id, editedAutoApproveKind: 'entry', fireflyTransactionId: 'ff-8' });
    const events: unknown[] = [];
    const on = (e: unknown) => events.push(e);
    sseEmitter.on('message', on);
    try {
      expect((await idRoute.DELETE(ctx({ params: { id: String(id) } }))).status).toBe(204);
    } finally {
      sseEmitter.off('message', on);
    }
    const get = (mid: number) => db.select().from(schema.messages).where(eq(schema.messages.id, mid)).get();
    expect(get(failed.id)).toMatchObject({
      status: 'pending_review', autoApproveRuleId: null, extractedAmount: '12.500',
      fireflyPostError: null, fireflyRequestPayload: null, fireflyResponseStatus: null, fireflyResponseBody: null,
    });
    expect(get(posted.id)).toMatchObject({ status: 'auto_approved', autoApproveRuleId: null, fireflyTransactionId: 'ff-7' });
    expect(get(edited.id)).toMatchObject({ status: 'approved', autoApproveRuleId: null, editedAutoApproveKind: 'entry' });
    expect(events).toContainEqual({ type: 'message:update', id: failed.id, status: 'pending_review' });
    // Its SMS names and tag lines go with it (ON DELETE CASCADE).
    expect(db.select().from(schema.ruleMatches).all()).toEqual([]);
    expect(db.select().from(schema.ruleTagLines).all()).toEqual([]);
    expect((await idRoute.DELETE(ctx({ params: { id: String(id) } }))).status).toBe(404);
  });
});

describe('SMS names', () => {
  it('adds one (409 when any Rule has it) and flags a {token} pattern only for a known token', async () => {
    const { db } = dbModule;
    db.insert(schema.dynamicTokens).values({ name: 'branch', shape: '\\d+', createdAt: 1, updatedAt: 1 }).run();
    const id = fx.addAlias(db, 'SHOP 1', 'Shop').ruleId;
    const added = await addMatch(id, ' SUPER MART {branch} ');
    expect(added.status).toBe(201);
    expect(await added.json()).toMatchObject({ smsName: 'SUPER MART {branch}', isPattern: true });
    expect(await (await addMatch(id, 'A {nope}')).json()).toMatchObject({ isPattern: false });
    expect((await addMatch(id, 'SHOP 1')).status).toBe(409);
    expect((await addMatch(99999, 'Z')).status).toBe(404);
  });

  // Q7 — removing the last thing in a Rule removes the Rule.
  it('removing the last SMS name deletes an otherwise empty Rule; not while a tag line remains', async () => {
    const { db } = dbModule;
    const a = fx.addAlias(db, 'SHOP 1', 'Shop');
    expect(await (await delMatch(a.ruleId, a.matchId)).json()).toEqual({ ruleDeleted: true });
    expect(ruleCount()).toBe(0);

    const b = fx.addAlias(db, 'SHOP 2', 'Fooddash');
    insertLine();
    expect(await (await delMatch(b.ruleId, b.matchId)).json()).toEqual({ ruleDeleted: false });
    expect(ruleCount()).toBe(1);
    expect((await delMatch(b.ruleId, b.matchId)).status).toBe(404);
  });
});

describe('tag lines', () => {
  it('validates like the old auto-tag rules, with From optional', async () => {
    const ruleId = fx.setAutoApprove(dbModule.db, 'Fooddash', null);
    expect((await linesRoute.POST(ctx({ params: { id: String(ruleId) }, request: req('POST', 'not json') }))).status).toBe(400);
    expect((await addLine(ruleId, { fromAccount: 'a', category: 'c' })).status).toBe(400);
    expect((await addLine(ruleId, { messageTypeId: 1.5, category: 'c' })).status).toBe(400);
    expect((await addLine(ruleId, { messageTypeId: typeId, tags: 'x' })).status).toBe(400);
    const nothing = await addLine(ruleId, { messageTypeId: typeId, category: '  ', tags: [] });
    expect(nothing.status).toBe(400);
    expect(nothing.headers.get('Content-Type')).not.toMatch(/json/);
    expect((await addLine(ruleId, { messageTypeId: 99999, category: 'c' })).status).toBe(404);

    const any = await addLine(ruleId, { messageTypeId: typeId, fromAccount: '  ', category: ' 🍽️ Takeout ', tags: ['b ', 'a', 'b', ''] });
    expect(any.status).toBe(201);
    expect(await any.json()).toMatchObject({ fromAccount: null, category: '🍽️ Takeout', tags: ['b', 'a'] });
    expect((await addLine(ruleId, { messageTypeId: typeId, category: 'x' })).status).toBe(409);
    expect((await addLine(ruleId, { messageTypeId: typeId, fromAccount: 'Main Card', category: 'x' })).status).toBe(201);
    expect((await addLine(ruleId, { messageTypeId: otherTypeId, category: 'x' })).status).toBe(201);
  });

  it('edits (409 onto a sibling, 400 leaving nothing set, clearing category while tags remain)', async () => {
    const line = insertLine();
    const sibling = insertLine({ fromAccount: null });
    const ruleId = line.ruleId;
    const res = await putLine(ruleId, line.id, { category: '🛒 Groceries' });
    expect(res.status).toBe(200);
    expect((await res.json()).updatedAt).toBeGreaterThan(line.updatedAt);
    expect((await putLine(ruleId, line.id, { fromAccount: 'Main Card', messageTypeId: typeId })).status).toBe(200);
    expect((await putLine(ruleId, line.id, { fromAccount: null })).status).toBe(409);
    expect((await putLine(ruleId, sibling.id, { category: null })).status).toBe(400);
    await putLine(ruleId, sibling.id, { tags: ['keep'] });
    expect(await (await putLine(ruleId, sibling.id, { category: null })).json()).toMatchObject({ category: null, tags: ['keep'] });
    expect((await putLine(ruleId, line.id, { messageTypeId: 99999 })).status).toBe(404);
    expect((await putLine(ruleId, 99999, { category: 'x' })).status).toBe(404);
  });

  it('removing the last tag line deletes an otherwise empty Rule (Q7)', async () => {
    const line = insertLine();
    expect(await (await delLine(line.ruleId, line.id)).json()).toEqual({ ruleDeleted: true });
    expect(ruleCount()).toBe(0);
  });
});

describe('POST /api/rules/apply', () => {
  it('seeds only pre-post, classified rows and reports counts', async () => {
    const { db } = dbModule;
    insertLine({ tags: JSON.stringify(['🪙 Reconcilable']) });
    const pending = insertMessage({ status: 'pending_review' });
    const failed = insertMessage({ status: 'post_failed' });
    const posted = insertMessage({ status: 'approved', fireflyTransactionId: '3591' });
    const triage = insertMessage({ status: 'pending_triage', typeId: null });
    const body = await (await apply({})).json();
    expect(body).toMatchObject({ dryRun: false, scanned: 2, matched: 2, categoriesSet: 2, tagsSet: 2, failed: [] });
    const category = (id: number) => db.select().from(schema.messages).where(eq(schema.messages.id, id)).get()!.category;
    expect([category(pending.id), category(failed.id), category(posted.id), category(triage.id)])
      .toEqual(['🍽️ Takeout', '🍽️ Takeout', null, null]);
  });

  it('honours never-clobber, writes nothing on a dry run', async () => {
    insertLine();
    const manual = insertMessage({ category: 'mine' });
    expect(await (await apply({})).json()).toMatchObject({ matched: 1, categoriesSet: 0, skippedAlreadySet: 1, changedIds: [] });
    dbModule.db.delete(schema.messages).where(eq(schema.messages.id, manual.id)).run();
    const msg = insertMessage();
    expect(await (await apply({ dryRun: true })).json()).toMatchObject({ dryRun: true, categoriesSet: 1, changedIds: [msg.id] });
    expect(dbModule.db.select().from(schema.messages).where(eq(schema.messages.id, msg.id)).get()!.category).toBeNull();
  });

  it('scopes to one Rule or one tag line; 404 / 400 on bad scopes', async () => {
    const { db } = dbModule;
    const anyFrom = insertLine({ fromAccount: null, category: 'any From' });
    const msg = insertMessage();
    insertLine({ toAccount: 'Kebab Place', category: 'Kebab' });
    expect(await (await apply({ tagLineId: anyFrom.id })).json()).toMatchObject({ categoriesSet: 1 });
    expect(db.select().from(schema.messages).where(eq(schema.messages.id, msg.id)).get()!.category).toBe('any From');
    expect((await apply({ ruleId: anyFrom.ruleId, dryRun: true })).status).toBe(200);
    expect((await apply({ ruleId: 9999 })).status).toBe(404);
    expect((await apply({ tagLineId: 'x' })).status).toBe(400);
    expect((await apply({ dryRun: 'yes' })).status).toBe(400);
    expect((await applyRoute.POST(ctx({ request: new Request('http://localhost/api/rules/apply', { method: 'POST' }) }))).status).toBe(200);
  });
});

// rule_tag_lines.message_type_id is NOT NULL with no DB cascade: both delete
// paths remove the lines first (fk-cascade-delete-check), and Rules left
// empty go too (Q7).
describe('message-type deletion cascades', () => {
  it('removes a type\'s tag lines and a Rule left empty; keeps a Rule with other content', async () => {
    const { db } = dbModule;
    insertLine();
    insertLine({ toAccount: 'Kebab Place' });
    fx.addAlias(db, 'KEBAB 1', 'Kebab Place');
    insertLine({ messageTypeId: otherTypeId, toAccount: 'Other' });
    expect((await typeRoute.DELETE(ctx({ params: { id: String(typeId) } }))).status).toBe(204);
    expect(db.select().from(schema.rules).all().map((r) => r.accountName).sort()).toEqual(['Kebab Place', 'Other']);
    expect(db.select().from(schema.ruleTagLines).all().map((l) => l.messageTypeId)).toEqual([otherTypeId]);
  });

  it('deleteBank() on a bank owning a tag-line type does not raise a FK error', () => {
    const { db } = dbModule;
    insertLine();
    expect(() => actions.deleteBank('example-bank', { db })).not.toThrow();
    expect(db.select().from(schema.ruleTagLines).all()).toHaveLength(0);
    expect(ruleCount()).toBe(0);
    expect(db.select().from(schema.messageTypes).all().map((t) => t.bankSlug)).toEqual(['cliq']);
  });

  it('rolls the whole cascade back when the message-type delete fails', () => {
    const { db } = dbModule;
    insertLine();
    const msg = insertMessage();
    const raw = db.$client;
    raw.exec("CREATE TRIGGER ak_test_block_type_delete BEFORE DELETE ON message_types BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;");
    try {
      expect(() => typeRoute.DELETE(ctx({ params: { id: String(typeId) } }))).toThrow();
      expect(db.select().from(schema.ruleTagLines).all()).toHaveLength(1);
      expect(ruleCount()).toBe(1);
      expect(db.select().from(schema.messages).where(eq(schema.messages.id, msg.id)).get()!.typeId).toBe(typeId);
    } finally {
      raw.exec('DROP TRIGGER ak_test_block_type_delete;');
    }
  });
});

// HDD-TODO #209 — boundary checks only; behaviour is in auto-tag-posted.test.ts.
describe('POST /api/rules/apply-posted', () => {
  const applyPosted = (body: unknown) => applyPostedRoute.POST(ctx({ request: req('POST', body) }));
  const range = (n: number) => Array.from({ length: n }, (_, i) => 900000 + i);

  it('rejects malformed bodies and more than 50 distinct ids; de-duplicates first', async () => {
    for (const body of [{ ids: [], dryRun: true }, { ids: [1, 0], dryRun: true }, { ids: [1.5], dryRun: true }, { ids: [1] }]) {
      expect((await applyPosted(body)).status).toBe(400);
    }
    const tooMany = await applyPosted({ ids: range(51), dryRun: true });
    expect(await tooMany.text()).toBe('at most 50 ids per request');
    const { results } = await (await applyPosted({ ids: [...range(50), ...range(50)], dryRun: true })).json();
    expect(results).toHaveLength(50);
    expect(results[0]).toEqual({ id: 900000, outcome: 'not_found', category: null, tags: [], accountChanges: [] });
  });
});

// #257 — POST/PUT replies carry waitingCount; apply-waiting approves them.
describe('waitingCount and apply-waiting', () => {
  function seedWaiting() {
    const { db } = dbModule;
    db.insert(schema.settings).values({ id: 1, fireflyUrl: 'http://firefly.test', fireflyToken: 'tok', updatedAt: 1 }).run();
    const row = (dedupKey: string, extra: Record<string, unknown> = {}) => insertMessage({
      dedupKey, extractedAmount: '12.500', extractedCurrency: 'JOD', extractedToAccount: 'SAMPLE SHOP', ...extra,
    }).id;
    // The type's static To is Fooddash; make it SMS-driven like a transfer type.
    db.update(schema.messageTypes).set({ toAccount: null }).where(eq(schema.messageTypes.id, typeId)).run();
    return { match: row('a'), over: row('b', { extractedAmount: '99.000' }), failed: row('c', { status: 'post_failed' }) };
  }

  it('POST and PUT reply with the waiting count (0 when switched off)', async () => {
    seedWaiting();
    const created = await (await create({ accountName: 'Sample Bakery', matches: ['SAMPLE SHOP'], autoApprove: true, autoApproveMaxAmount: '20' })).json();
    expect(created.waitingCount).toBe(1);
    expect((await (await putRule(created.id, { autoApprove: false })).json()).waitingCount).toBe(0);
    expect((await (await putRule(created.id, { autoApprove: true })).json()).waitingCount).toBe(1);
  });

  // #278 (owner): "The confirm lists each row (date, From → To, amount) before
  // anything posts." The replies name the rows; apply-waiting takes that list.
  it('POST and PUT reply with the waiting ids ([] when switched off)', async () => {
    const { match } = seedWaiting();
    const created = await (await create({ accountName: 'Sample Bakery', matches: ['SAMPLE SHOP'], autoApprove: true, autoApproveMaxAmount: '20' })).json();
    expect(created.waitingIds).toEqual([match]);
    expect((await (await putRule(created.id, { autoApprove: false })).json()).waitingIds).toEqual([]);
  });

  it('apply-waiting with { ids } approves only the listed rows that still match', async () => {
    const { db } = dbModule;
    const { match, over } = seedWaiting();
    const other = insertMessage({ dedupKey: 'd', extractedAmount: '1.000', extractedCurrency: 'JOD', extractedToAccount: 'SAMPLE SHOP' }).id;
    const { id } = await (await create({ accountName: 'Sample Bakery', matches: ['SAMPLE SHOP'], autoApprove: true, autoApproveMaxAmount: '20' })).json();
    const f = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: { id: 'ff-1' } }) }) as Response);
    vi.stubGlobal('fetch', f);
    try {
      const res = await waitingRoute.POST(ctx({ params: { id: String(id) }, request: req('POST', { ids: [match, over] }) }));
      expect(await res.json()).toEqual({ approved: [match], failed: [], backToReview: [] });
    } finally {
      vi.unstubAllGlobals();
    }
    const status = (mid: number) => db.select().from(schema.messages).where(eq(schema.messages.id, mid)).get()!.status;
    expect([status(match), status(over), status(other)]).toEqual(['auto_approved', 'pending_review', 'pending_review']);
    const bad = await waitingRoute.POST(ctx({ params: { id: String(id) }, request: req('POST', { ids: 'x' }) }));
    expect(bad.status).toBe(400);
  });

  it('apply-waiting posts the match through mocked Firefly and leaves the rest; 404 for an unknown Rule', async () => {
    const { db } = dbModule;
    const { match, over, failed } = seedWaiting();
    const { id } = await (await create({ accountName: 'Sample Bakery', matches: ['SAMPLE SHOP'], autoApprove: true, autoApproveMaxAmount: '20' })).json();
    const f = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: { id: 'ff-1' } }) }) as Response);
    vi.stubGlobal('fetch', f);
    try {
      const res = await waitingRoute.POST(ctx({ params: { id: String(id) } }));
      expect(await res.json()).toEqual({ approved: [match], failed: [], backToReview: [] });
      expect(f.mock.calls.filter((c) => ((c as unknown[])[1] as RequestInit | undefined)?.method === 'POST')).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
    const status = (mid: number) => db.select().from(schema.messages).where(eq(schema.messages.id, mid)).get()!.status;
    expect([status(match), status(over), status(failed)]).toEqual(['auto_approved', 'pending_review', 'post_failed']);
    expect((await waitingRoute.POST(ctx({ params: { id: '99999' } }))).status).toBe(404);
  });
});
