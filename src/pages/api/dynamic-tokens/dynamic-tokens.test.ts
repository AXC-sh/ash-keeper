// Dynamic-token Phase B — route-level tests for the dynamic-token registry CRUD,
// mirroring card-accounts.test.ts's isolated-scratch-db approach (points
// DATABASE_PATH at a temp sqlite file *before* dynamically importing the db
// module or the route handlers, so it never touches the real dev DB).
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';

let dbModule: typeof import('../../../db/index.js');
let schema: typeof import('../../../db/schema.js');
let indexRoute: typeof import('./index.js');
let idRoute: typeof import('./[id].js');
let scratchDir: string;

function jsonRequest(url: string, method: string, body?: unknown): Request {
  return new Request(url, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

beforeAll(async () => {
  scratchDir = mkdtempSync(join(tmpdir(), 'ashkeeper-dynamic-tokens-test-'));
  process.env.DATABASE_PATH = join(scratchDir, 'test.sqlite');
  dbModule = await import('../../../db/index.js');
  schema = await import('../../../db/schema.js');
  indexRoute = await import('./index.js');
  idRoute = await import('./[id].js');
});

afterAll(() => {
  rmSync(scratchDir, { recursive: true, force: true });
});

beforeEach(() => {
  const { db } = dbModule;
  db.delete(schema.rules).run();
  db.delete(schema.dynamicTokens).run();
});

describe('GET /api/dynamic-tokens', () => {
  it('lists tokens ordered by name', async () => {
    const { db } = dbModule;
    db.insert(schema.dynamicTokens).values({ name: 'zzz', shape: '\\S+', createdAt: 1, updatedAt: 1 }).run();
    db.insert(schema.dynamicTokens).values({ name: 'aaa', shape: '\\d+', createdAt: 1, updatedAt: 1 }).run();

    const res = await indexRoute.GET({} as any);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.map((r: any) => r.name)).toEqual(['aaa', 'zzz']);
  });
});

describe('POST /api/dynamic-tokens', () => {
  it('rejects an empty name', async () => {
    const res = await indexRoute.POST({
      request: jsonRequest('http://localhost/api/dynamic-tokens', 'POST', { name: '  ', shape: '\\d+' }),
    } as any);
    expect(res.status).toBe(400);
  });

  it('rejects an invalid regex shape', async () => {
    const res = await indexRoute.POST({
      request: jsonRequest('http://localhost/api/dynamic-tokens', 'POST', { name: 'ref', shape: '(?<unclosed' }),
    } as any);
    expect(res.status).toBe(400);
  });

  it('creates a token with an explicit shape', async () => {
    const res = await indexRoute.POST({
      request: jsonRequest('http://localhost/api/dynamic-tokens', 'POST', { name: 'ref', shape: '\\d+' }),
    } as any);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.name).toBe('ref');
    expect(body.shape).toBe('\\d+');
  });

  it('defaults shape to \\S+ when omitted', async () => {
    const res = await indexRoute.POST({
      request: jsonRequest('http://localhost/api/dynamic-tokens', 'POST', { name: 'ref' }),
    } as any);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.shape).toBe('\\S+');
  });

  it('trims the name before storing/uniqueness-checking', async () => {
    const res = await indexRoute.POST({
      request: jsonRequest('http://localhost/api/dynamic-tokens', 'POST', { name: '  ref  ' }),
    } as any);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.name).toBe('ref');
  });

  it('409s on a duplicate name', async () => {
    const { db } = dbModule;
    db.insert(schema.dynamicTokens).values({ name: 'ref', shape: '\\S+', createdAt: 1, updatedAt: 1 }).run();
    const res = await indexRoute.POST({
      request: jsonRequest('http://localhost/api/dynamic-tokens', 'POST', { name: 'ref' }),
    } as any);
    expect(res.status).toBe(409);
  });
});

describe('PUT /api/dynamic-tokens/[id]', () => {
  it('404s for a nonexistent id', async () => {
    const res = await idRoute.PUT({
      params: { id: '999' },
      request: jsonRequest('http://localhost/api/dynamic-tokens/999', 'PUT', { shape: '\\d+' }),
    } as any);
    expect(res.status).toBe(404);
  });

  it('updates the shape, validating it compiles', async () => {
    const { db } = dbModule;
    const [row] = db.insert(schema.dynamicTokens).values({ name: 'ref', shape: '\\S+', createdAt: 1, updatedAt: 1 }).returning().all();
    const res = await idRoute.PUT({
      params: { id: String(row.id) },
      request: jsonRequest(`http://localhost/api/dynamic-tokens/${row.id}`, 'PUT', { shape: '\\d+' }),
    } as any);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.shape).toBe('\\d+');
  });

  it('rejects an invalid regex shape on update', async () => {
    const { db } = dbModule;
    const [row] = db.insert(schema.dynamicTokens).values({ name: 'ref', shape: '\\S+', createdAt: 1, updatedAt: 1 }).returning().all();
    const res = await idRoute.PUT({
      params: { id: String(row.id) },
      request: jsonRequest(`http://localhost/api/dynamic-tokens/${row.id}`, 'PUT', { shape: '(?<unclosed' }),
    } as any);
    expect(res.status).toBe(400);
  });

  it('409s when renaming to another token\'s existing name', async () => {
    const { db } = dbModule;
    db.insert(schema.dynamicTokens).values({ name: 'ref', shape: '\\S+', createdAt: 1, updatedAt: 1 }).run();
    const [row2] = db.insert(schema.dynamicTokens).values({ name: 'auth_code', shape: '\\S+', createdAt: 1, updatedAt: 1 }).returning().all();
    const res = await idRoute.PUT({
      params: { id: String(row2.id) },
      request: jsonRequest(`http://localhost/api/dynamic-tokens/${row2.id}`, 'PUT', { name: 'ref' }),
    } as any);
    expect(res.status).toBe(409);
  });

  it('allows renaming to its own current name (no false conflict)', async () => {
    const { db } = dbModule;
    const [row] = db.insert(schema.dynamicTokens).values({ name: 'ref', shape: '\\S+', createdAt: 1, updatedAt: 1 }).returning().all();
    const res = await idRoute.PUT({
      params: { id: String(row.id) },
      request: jsonRequest(`http://localhost/api/dynamic-tokens/${row.id}`, 'PUT', { name: 'ref' }),
    } as any);
    expect(res.status).toBe(200);
  });
});

describe('DELETE /api/dynamic-tokens/[id]', () => {
  it('deletes a token with no FK check (no referencing table exists for it)', async () => {
    const { db } = dbModule;
    const [row] = db.insert(schema.dynamicTokens).values({ name: 'ref', shape: '\\S+', createdAt: 1, updatedAt: 1 }).returning().all();
    const res = await idRoute.DELETE({ params: { id: String(row.id) } } as any);
    expect(res.status).toBe(204);
    expect(db.select().from(schema.dynamicTokens).all()).toHaveLength(0);
  });

  it('404s for a nonexistent id', async () => {
    const res = await idRoute.DELETE({ params: { id: '999' } } as any);
    expect(res.status).toBe(404);
  });

  // #278 Q9 (owner): "A token in use can't be deleted (you're told
  // which Rule uses it)."
  it('409s while a Rule SMS name uses the token, naming the Rule', async () => {
    const { db } = dbModule;
    const [token] = db.insert(schema.dynamicTokens).values({ name: 'branch', shape: '\\d+', createdAt: 1, updatedAt: 1 }).returning().all();
    const [rule] = db.insert(schema.rules).values({ accountName: 'Supermart', createdAt: 1, updatedAt: 1 }).returning().all();
    const [match] = db.insert(schema.ruleMatches).values({ ruleId: rule.id, smsName: 'SUPER MART {branch}', createdAt: 1 }).returning().all();
    const res = await idRoute.DELETE({ params: { id: String(token.id) } } as any);
    expect(res.status).toBe(409);
    expect(await res.text()).toBe('Token "branch" is used by Rule "Supermart" (SMS name "SUPER MART {branch}")');
    db.delete(schema.ruleMatches).where(eq(schema.ruleMatches.id, match.id)).run();
    expect((await idRoute.DELETE({ params: { id: String(token.id) } } as any)).status).toBe(204);
  });
});

// #278 (owner): "Rewrite the SMS names (Recommended)" — a {branch} SMS name
// becomes {store} automatically; "nothing breaks."
describe('PUT /api/dynamic-tokens/[id] rename with Rule SMS names', () => {
  it('rewrites {old} to {new} in every SMS name that uses it, leaving others alone', async () => {
    const { db } = dbModule;
    const [token] = db.insert(schema.dynamicTokens).values({ name: 'branch', shape: '\\d+', createdAt: 1, updatedAt: 1 }).returning().all();
    const [rule] = db.insert(schema.rules).values({ accountName: 'Placeholder Diner', createdAt: 1, updatedAt: 1 }).returning().all();
    db.insert(schema.ruleMatches).values([
      { ruleId: rule.id, smsName: 'PLACEHOLDER DINER {branch}', createdAt: 1 },
      { ruleId: rule.id, smsName: 'PLACEHOLDER {branch} KIOSK {branch}', createdAt: 1 },
      { ruleId: rule.id, smsName: 'PLACEHOLDER {branchx}', createdAt: 1 },
    ]).run();
    const res = await idRoute.PUT({
      params: { id: String(token.id) },
      request: jsonRequest(`http://localhost/api/dynamic-tokens/${token.id}`, 'PUT', { name: 'store' }),
    } as any);
    expect(res.status).toBe(200);
    expect((await res.json()).name).toBe('store');
    const names = db.select({ s: schema.ruleMatches.smsName }).from(schema.ruleMatches).all().map((r) => r.s).sort();
    expect(names).toEqual(['PLACEHOLDER DINER {store}', 'PLACEHOLDER {branchx}', 'PLACEHOLDER {store} KIOSK {store}']);
  });

  it('409s and changes nothing when a rewritten SMS name would clash with an existing one', async () => {
    const { db } = dbModule;
    const [token] = db.insert(schema.dynamicTokens).values({ name: 'branch', shape: '\\d+', createdAt: 1, updatedAt: 1 }).returning().all();
    const [rule] = db.insert(schema.rules).values({ accountName: 'Placeholder Diner', createdAt: 1, updatedAt: 1 }).returning().all();
    db.insert(schema.ruleMatches).values([
      { ruleId: rule.id, smsName: 'PLACEHOLDER {branch}', createdAt: 1 },
      { ruleId: rule.id, smsName: 'PLACEHOLDER {store}', createdAt: 1 },
    ]).run();
    const res = await idRoute.PUT({
      params: { id: String(token.id) },
      request: jsonRequest(`http://localhost/api/dynamic-tokens/${token.id}`, 'PUT', { name: 'store' }),
    } as any);
    expect(res.status).toBe(409);
    expect(await res.text()).toBe('Renaming would turn SMS name "PLACEHOLDER {branch}" into "PLACEHOLDER {store}", which Rule "Placeholder Diner" already has');
    expect(db.select().from(schema.dynamicTokens).get()?.name).toBe('branch');
    expect(db.select({ s: schema.ruleMatches.smsName }).from(schema.ruleMatches).all().map((r) => r.s).sort()).toEqual(['PLACEHOLDER {branch}', 'PLACEHOLDER {store}']);
  });
  // #280 — two rewritten names landing on the same name hit the unique index (a 500 before).
  it('409s and changes nothing when two rewritten SMS names would become the same name', async () => {
    const { db } = dbModule;
    const [token] = db.insert(schema.dynamicTokens).values({ name: 'branch', shape: '\\d+', createdAt: 1, updatedAt: 1 }).returning().all();
    const [rule] = db.insert(schema.rules).values({ accountName: 'Placeholder Diner', createdAt: 1, updatedAt: 1 }).returning().all();
    db.insert(schema.ruleMatches).values([
      { ruleId: rule.id, smsName: 'PLACEHOLDER {branch} {store}', createdAt: 1 },
      { ruleId: rule.id, smsName: 'PLACEHOLDER {store} {branch}', createdAt: 1 },
    ]).run();
    const res = await idRoute.PUT({
      params: { id: String(token.id) },
      request: jsonRequest(`http://localhost/api/dynamic-tokens/${token.id}`, 'PUT', { name: 'store' }),
    } as any);
    expect(res.status).toBe(409);
    expect(await res.text()).toBe('Renaming would turn SMS names "PLACEHOLDER {branch} {store}" and "PLACEHOLDER {store} {branch}" both into "PLACEHOLDER {store} {store}"');
    expect(db.select().from(schema.dynamicTokens).get()?.name).toBe('branch');
    expect(db.select({ s: schema.ruleMatches.smsName }).from(schema.ruleMatches).all().map((r) => r.s).sort())
      .toEqual(['PLACEHOLDER {branch} {store}', 'PLACEHOLDER {store} {branch}']);
  });
});

// #280 (owner, T1): "Before saving the token, a confirm lists the SMS names that
// will start matching as patterns; Yes saves, No leaves everything as it is."
describe('a token that turns exact SMS names into patterns needs confirm: true', () => {
  function seedRule(smsNames: string[]) {
    const { db } = dbModule;
    const [rule] = db.insert(schema.rules).values({ accountName: 'Placeholder Diner', createdAt: 1, updatedAt: 1 }).returning().all();
    db.insert(schema.ruleMatches).values(smsNames.map((smsName) => ({ ruleId: rule.id, smsName, createdAt: 1 }))).run();
  }
  const tokenNames = () => dbModule.db.select().from(schema.dynamicTokens).all().map((t) => t.name).sort();
  const smsNames = () => dbModule.db.select({ s: schema.ruleMatches.smsName }).from(schema.ruleMatches).all().map((r) => r.s).sort();

  it('create: 409 listing the SMS names and their Rules, nothing saved; confirm: true saves', async () => {
    seedRule(['PLACEHOLDER {ref}', 'PLACEHOLDER PLAIN', 'PLACEHOLDER {refx}']);
    const res = await indexRoute.POST({ request: jsonRequest('http://localhost/api/dynamic-tokens', 'POST', { name: 'ref' }) } as any);
    expect(res.status).toBe(409);
    expect(res.headers.get('Content-Type')).toBe('application/json');
    expect(await res.json()).toEqual({
      error: 'Token "ref" would make 1 SMS name match as a pattern',
      confirmNeeded: true,
      smsNames: [{ smsName: 'PLACEHOLDER {ref}', ruleName: 'Placeholder Diner' }],
    });
    expect(tokenNames()).toEqual([]);
    const ok = await indexRoute.POST({ request: jsonRequest('http://localhost/api/dynamic-tokens', 'POST', { name: 'ref', confirm: true }) } as any);
    expect(ok.status).toBe(201);
    expect(tokenNames()).toEqual(['ref']);
  });

  it('create with no such SMS name needs no confirm', async () => {
    seedRule(['PLACEHOLDER {refx}']);
    const res = await indexRoute.POST({ request: jsonRequest('http://localhost/api/dynamic-tokens', 'POST', { name: 'ref' }) } as any);
    expect(res.status).toBe(201);
  });

  it('rename: 409 for names holding {new} (not the rewritten {old} ones), nothing changed; confirm: true renames', async () => {
    const { db } = dbModule;
    const [token] = db.insert(schema.dynamicTokens).values({ name: 'branch', shape: '\\d+', createdAt: 1, updatedAt: 1 }).returning().all();
    seedRule(['PLACEHOLDER {branch}', 'PLACEHOLDER KIOSK {store}']);
    const put = (body: unknown) => idRoute.PUT({
      params: { id: String(token.id) }, request: jsonRequest(`http://localhost/api/dynamic-tokens/${token.id}`, 'PUT', body),
    } as any);
    const res = await put({ name: 'store' });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ confirmNeeded: true, smsNames: [{ smsName: 'PLACEHOLDER KIOSK {store}', ruleName: 'Placeholder Diner' }] });
    expect(tokenNames()).toEqual(['branch']);
    expect(smsNames()).toEqual(['PLACEHOLDER KIOSK {store}', 'PLACEHOLDER {branch}']);
    expect((await put({ name: 'store', confirm: true })).status).toBe(200);
    expect(tokenNames()).toEqual(['store']);
    expect(smsNames()).toEqual(['PLACEHOLDER KIOSK {store}', 'PLACEHOLDER {store}']);
    // A shape-only edit never asks.
    expect((await put({ shape: '\\w+' })).status).toBe(200);
  });
});
