// HDD-TODO #243 review finding 4 — edit-posted.ts takes `direction`, so a
// posted dynamic row stuck in edit_failed (undecidable) can be given one.
// Same isolated-temp-DB approach as edit-manual-override.test.ts. No Firefly
// is configured here: the push fails (edit_failed) but the local save stands.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';

let dbModule: typeof import('../../../db/index.js');
let schema: typeof import('../../../db/schema.js');
let editPostedRoute: typeof import('./[id]/edit-posted.js');
let scratchDir: string;

beforeAll(async () => {
  scratchDir = mkdtempSync(join(tmpdir(), 'ashkeeper-edit-posted-direction-test-'));
  process.env.DATABASE_PATH = join(scratchDir, 'test.sqlite');
  dbModule = await import('../../../db/index.js');
  schema = await import('../../../db/schema.js');
  editPostedRoute = await import('./[id]/edit-posted.js');
});

afterAll(() => {
  rmSync(scratchDir, { recursive: true, force: true });
});

let dynamicId: number;
let fixedId: number;

beforeEach(() => {
  const { db } = dbModule;
  const { messages, messageTypes, banks } = schema;
  db.delete(messages).run();
  db.delete(messageTypes).run();
  db.delete(banks).run();
  const now = Date.now();
  db.insert(banks).values({ slug: 'example-bank', displayName: 'Example Bank', senderMatch: 'ExampleBank', createdAt: now }).run();
  const type = (name: string, direction: 'dynamic' | 'withdrawal') => db.insert(messageTypes).values({
    bankSlug: 'example-bank', name, pattern: 'x', fieldMap: '{}', fromAccount: 'New Sender', toAccount: null,
    cardResolvesSide: 'none', direction, sampleSms: 'x', createdAt: now, updatedAt: now,
  }).returning({ id: messageTypes.id }).all()[0].id;
  const msg = (typeId: number, key: string) => db.insert(messages).values({
    bankSlug: 'example-bank', smsTs: '2031-01-01T00:00:00+03:00', receivedAt: now, smsBody: 'x', source: 'webhook',
    dedupKey: key, status: 'edit_failed', fireflyTransactionId: '123', typeId, createdAt: now,
  }).returning({ id: messages.id }).all()[0].id;
  dynamicId = msg(type('Dynamic', 'dynamic'), 'k-dyn');
  fixedId = msg(type('Fixed', 'withdrawal'), 'k-fixed');
});

const post = (id: number, body: unknown) => editPostedRoute.POST({
  params: { id: String(id) },
  request: new Request('http://localhost', { method: 'POST', body: JSON.stringify(body) }),
} as any);
const direction = (id: number) =>
  dbModule.db.select().from(schema.messages).where(eq(schema.messages.id, id)).get()!.direction;

describe('POST /api/messages/[id]/edit-posted — direction', () => {
  it('saves a direction on a posted dynamic-template row', async () => {
    const res = await post(dynamicId, { direction: 'deposit' });
    expect(res.status).toBe(200);
    expect(direction(dynamicId)).toBe('deposit');
  });

  it('refuses a bad value and a fixed-type row, saving nothing', async () => {
    expect((await post(dynamicId, { direction: 'dynamic' })).status).toBe(400);
    expect(direction(dynamicId)).toBeNull();
    expect((await post(fixedId, { direction: 'deposit' })).status).toBe(400);
    expect(direction(fixedId)).toBeNull();
  });
});
