// Currency-overrides feature — route-level tests for the currency-name →
// ISO 4217 code registry CRUD, mirroring dynamic-tokens.test.ts's isolated-
// scratch-db approach (points DATABASE_PATH at a temp sqlite file *before*
// dynamically importing the db module or the route handlers, so it never
// touches the real dev DB). Note: makeDb() runs the real migrations
// against this scratch file too, so the 3 migration-seeded rows
// (دولار امريكي/دولار أمريكي/دينار أردني) exist here by default — tests
// that need a clean slate delete them in beforeEach, same as
// dynamic-tokens.test.ts's own beforeEach.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
  scratchDir = mkdtempSync(join(tmpdir(), 'ashkeeper-currency-overrides-test-'));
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
  db.delete(schema.currencyOverrides).run();
});

describe('GET /api/currency-overrides', () => {
  it('lists overrides ordered by rawText', async () => {
    const { db } = dbModule;
    db.insert(schema.currencyOverrides).values({ rawText: 'zzz', isoCode: 'ZZZ', createdAt: 1, updatedAt: 1 }).run();
    db.insert(schema.currencyOverrides).values({ rawText: 'aaa', isoCode: 'AAA', createdAt: 1, updatedAt: 1 }).run();

    const res = await indexRoute.GET({} as any);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.map((r: any) => r.rawText)).toEqual(['aaa', 'zzz']);
  });
});

describe('POST /api/currency-overrides', () => {
  it('rejects an empty rawText', async () => {
    const res = await indexRoute.POST({
      request: jsonRequest('http://localhost/api/currency-overrides', 'POST', { rawText: '  ', isoCode: 'JOD' }),
    } as any);
    expect(res.status).toBe(400);
  });

  it('rejects a missing isoCode', async () => {
    const res = await indexRoute.POST({
      request: jsonRequest('http://localhost/api/currency-overrides', 'POST', { rawText: 'دينار كويتي' }),
    } as any);
    expect(res.status).toBe(400);
  });

  it('rejects an isoCode that is not 3 letters', async () => {
    const res = await indexRoute.POST({
      request: jsonRequest('http://localhost/api/currency-overrides', 'POST', { rawText: 'دينار كويتي', isoCode: 'KWDD' }),
    } as any);
    expect(res.status).toBe(400);
  });

  it('creates an override and uppercases the isoCode', async () => {
    const res = await indexRoute.POST({
      request: jsonRequest('http://localhost/api/currency-overrides', 'POST', { rawText: 'دينار كويتي', isoCode: 'kwd' }),
    } as any);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.rawText).toBe('دينار كويتي');
    expect(body.isoCode).toBe('KWD');
  });

  it('trims rawText before storing/uniqueness-checking', async () => {
    const res = await indexRoute.POST({
      request: jsonRequest('http://localhost/api/currency-overrides', 'POST', { rawText: '  دينار كويتي  ', isoCode: 'KWD' }),
    } as any);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.rawText).toBe('دينار كويتي');
  });

  it('409s on a duplicate rawText', async () => {
    const { db } = dbModule;
    db.insert(schema.currencyOverrides).values({ rawText: 'دينار كويتي', isoCode: 'KWD', createdAt: 1, updatedAt: 1 }).run();
    const res = await indexRoute.POST({
      request: jsonRequest('http://localhost/api/currency-overrides', 'POST', { rawText: 'دينار كويتي', isoCode: 'KWD' }),
    } as any);
    expect(res.status).toBe(409);
  });
});

describe('PUT /api/currency-overrides/[id]', () => {
  it('404s for a nonexistent id', async () => {
    const res = await idRoute.PUT({
      params: { id: '999' },
      request: jsonRequest('http://localhost/api/currency-overrides/999', 'PUT', { isoCode: 'KWD' }),
    } as any);
    expect(res.status).toBe(404);
  });

  it('updates the isoCode, validating its shape', async () => {
    const { db } = dbModule;
    const [row] = db.insert(schema.currencyOverrides).values({ rawText: 'دينار كويتي', isoCode: 'KWD', createdAt: 1, updatedAt: 1 }).returning().all();
    const res = await idRoute.PUT({
      params: { id: String(row.id) },
      request: jsonRequest(`http://localhost/api/currency-overrides/${row.id}`, 'PUT', { isoCode: 'jod' }),
    } as any);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isoCode).toBe('JOD');
  });

  it('rejects an invalid isoCode shape on update', async () => {
    const { db } = dbModule;
    const [row] = db.insert(schema.currencyOverrides).values({ rawText: 'دينار كويتي', isoCode: 'KWD', createdAt: 1, updatedAt: 1 }).returning().all();
    const res = await idRoute.PUT({
      params: { id: String(row.id) },
      request: jsonRequest(`http://localhost/api/currency-overrides/${row.id}`, 'PUT', { isoCode: '12' }),
    } as any);
    expect(res.status).toBe(400);
  });

  it("409s when renaming to another override's existing rawText", async () => {
    const { db } = dbModule;
    db.insert(schema.currencyOverrides).values({ rawText: 'دينار كويتي', isoCode: 'KWD', createdAt: 1, updatedAt: 1 }).run();
    const [row2] = db.insert(schema.currencyOverrides).values({ rawText: 'ريال سعودي', isoCode: 'SAR', createdAt: 1, updatedAt: 1 }).returning().all();
    const res = await idRoute.PUT({
      params: { id: String(row2.id) },
      request: jsonRequest(`http://localhost/api/currency-overrides/${row2.id}`, 'PUT', { rawText: 'دينار كويتي' }),
    } as any);
    expect(res.status).toBe(409);
  });

  it('allows renaming to its own current rawText (no false conflict)', async () => {
    const { db } = dbModule;
    const [row] = db.insert(schema.currencyOverrides).values({ rawText: 'دينار كويتي', isoCode: 'KWD', createdAt: 1, updatedAt: 1 }).returning().all();
    const res = await idRoute.PUT({
      params: { id: String(row.id) },
      request: jsonRequest(`http://localhost/api/currency-overrides/${row.id}`, 'PUT', { rawText: 'دينار كويتي' }),
    } as any);
    expect(res.status).toBe(200);
  });
});

describe('DELETE /api/currency-overrides/[id]', () => {
  it('deletes an override with no FK check (no referencing table exists for it)', async () => {
    const { db } = dbModule;
    const [row] = db.insert(schema.currencyOverrides).values({ rawText: 'دينار كويتي', isoCode: 'KWD', createdAt: 1, updatedAt: 1 }).returning().all();
    const res = await idRoute.DELETE({ params: { id: String(row.id) } } as any);
    expect(res.status).toBe(204);
    expect(db.select().from(schema.currencyOverrides).all().find((r) => r.id === row.id)).toBeUndefined();
  });

  it('404s for a nonexistent id', async () => {
    const res = await idRoute.DELETE({ params: { id: '999' } } as any);
    expect(res.status).toBe(404);
  });
});
