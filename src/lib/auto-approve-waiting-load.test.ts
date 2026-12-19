// #280 — findWaitingForRule loads the SMS-name aliases once per call, not once
// per Review row (the matcher used to reload them for every row).
import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import * as schema from '../db/schema.js';
import { addAlias, setAutoApprove } from './test-rules.js';

const rulesModule = vi.hoisted(() => ({ loadAliases: vi.fn() }));
vi.mock('./rules.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./rules.js')>();
  rulesModule.loadAliases.mockImplementation(actual.loadAliases);
  return { ...actual, loadAliases: rulesModule.loadAliases };
});
const { findWaitingForRule } = await import('./auto-approve.js');

describe('findWaitingForRule', () => {
  it('loads the aliases once for many rows, and still finds every match', () => {
    const sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    const db = drizzle(sqlite, { schema });
    migrate(db, { migrationsFolder: resolve(dirname(fileURLToPath(import.meta.url)), '../db/migrations') });
    db.insert(schema.banks).values({ slug: 'example-bank', displayName: 'Example Bank', senderMatch: 'x', createdAt: 1 }).run();
    const [type] = db.insert(schema.messageTypes).values({
      bankSlug: 'example-bank', name: 'Card', pattern: 'x', fieldMap: '{}', fromAccount: 'Main Account', toAccount: null,
      cardResolvesSide: 'none', direction: 'withdrawal', autoApprove: false, sampleSms: 'x', createdAt: 1, updatedAt: 1,
    }).returning().all();
    db.insert(schema.settings).values({ id: 1, fireflyUrl: '', fireflyToken: '', updatedAt: 1 }).run();
    const { ruleId } = addAlias(db, 'SAMPLE SHOP', 'Sample Bakery');
    setAutoApprove(db, 'Sample Bakery', null);
    const ids = ['SAMPLE SHOP', 'SAMPLE SHOP', 'OTHER SHOP'].map((to, i) => db.insert(schema.messages).values({
      bankSlug: 'example-bank', smsTs: '2031-06-06T10:32:00+03:00', receivedAt: 1, smsBody: 'x', source: 'webhook',
      dedupKey: `k-${i}`, status: 'pending_review', typeId: type.id, extractedAmount: '1.000', extractedCurrency: 'JOD',
      extractedToAccount: to, createdAt: 1,
    }).returning().get().id);
    rulesModule.loadAliases.mockClear();
    expect(findWaitingForRule(ruleId, db as never)).toEqual(ids.slice(0, 2));
    expect(rulesModule.loadAliases).toHaveBeenCalledTimes(1);
  });
});
