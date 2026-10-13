// Dynamic-token Phase B — route-level tests for the dynamic-token registry CRUD,
// mirroring card-accounts.test.ts's isolated-scratch-db approach (points
// DATABASE_PATH at a temp sqlite file *before* dynamically importing the db
// module or the route handlers, so it never touches the real dev DB).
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
});
