// #247 — list routes omit the heavy Firefly fields; /api-call serves them.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let listRoute: typeof import('./index.js');
let apiCallRoute: typeof import('./[id]/api-call.js');
let scratchDir: string;
let withId: number;
let withoutId: number;

beforeAll(async () => {
  scratchDir = mkdtempSync(join(tmpdir(), 'ashkeeper-list-lean-test-'));
  process.env.DATABASE_PATH = join(scratchDir, 'test.sqlite');
  const { db } = await import('../../../db/index.js');
  const { messages, banks } = await import('../../../db/schema.js');
  listRoute = await import('./index.js');
  apiCallRoute = await import('./[id]/api-call.js');
  db.insert(banks).values({ slug: 'b', displayName: 'B', senderMatch: 'B', createdAt: Date.now() }).run();
  const base = { bankSlug: 'b', smsTs: '2031-01-01T00:00:00+03:00', receivedAt: Date.now(), smsBody: 'x', source: 'manual' as const, status: 'approved' as const, createdAt: Date.now() };
  [withId] = db.insert(messages).values({ ...base, dedupKey: 'k1', fireflyRequestPayload: '{"a":1}', fireflyResponseBody: '{"data":{"id":"9"}}', fireflyResponseStatus: 200 }).returning({ id: messages.id }).all().map((r) => r.id);
  [withoutId] = db.insert(messages).values({ ...base, dedupKey: 'k2' }).returning({ id: messages.id }).all().map((r) => r.id);
});

afterAll(() => rmSync(scratchDir, { recursive: true, force: true }));

describe('lean list + api-call route', () => {
  it('list omits heavy fields and flags hasFireflyRequest', async () => {
    const res = await listRoute.GET({ url: new URL('http://x/api/messages?status=approved') } as any);
    const rows = (await res.json()) as any[];
    const a = rows.find((r) => r.id === withId);
    const b = rows.find((r) => r.id === withoutId);
    expect('fireflyRequestPayload' in a).toBe(false);
    expect('fireflyResponseBody' in a).toBe(false);
    expect(a.hasFireflyRequest).toBe(true);
    expect(b.hasFireflyRequest).toBe(false);
  });

  it('api-call returns the fields; 404 unknown; 400 bad id', async () => {
    const ok = await apiCallRoute.GET({ params: { id: String(withId) } } as any);
    expect(await ok.json()).toEqual({
      fireflyRequestPayload: '{"a":1}', fireflyResponseBody: '{"data":{"id":"9"}}',
      fireflyResponseStatus: 200, fireflyPostError: null,
    });
    expect((await apiCallRoute.GET({ params: { id: '99999' } } as any)).status).toBe(404);
    expect((await apiCallRoute.GET({ params: { id: 'abc' } } as any)).status).toBe(400);
  });
});
