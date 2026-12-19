import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// #278 — migration 0038 merges account_overrides / auto_tag_rules /
// auto_approve_rules into rules / rule_matches / rule_tag_lines. Builds a DB
// at 0037, seeds old rows (including the merge edge cases live data lacks),
// then applies 0038 exactly as makeDb does.
const migrationsFolder = resolve('src/db/migrations');

function dbAt0037() {
  const dir = mkdtempSync(join(tmpdir(), 'ak-0038-'));
  cpSync(migrationsFolder, dir, { recursive: true });
  const journalPath = join(dir, 'meta/_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
  journal.entries = journal.entries.filter((e: { idx: number }) => e.idx < 38);
  writeFileSync(journalPath, JSON.stringify(journal));
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  migrate(drizzle(sqlite), { migrationsFolder: dir });
  return sqlite;
}

function seed(s: Database.Database) {
  s.exec(`
    INSERT INTO banks (slug, display_name, sender_match, created_at) VALUES ('b', 'B', 'B', 1);
    INSERT INTO message_types (id, bank_slug, name, pattern, field_map, direction, sample_sms, created_at, updated_at)
      VALUES (7, 'b', 'Card', 'x', '{}', 'withdrawal', 'x', 1, 1);
    INSERT INTO account_overrides (id, original_account_name, override_account_name, override_account_id, created_at) VALUES
      (4, 'OMAR', 'SHOP', NULL, 10),
      (30, 'SALEM', 'SHOP ', 18, 30),   -- same alias, trailing space; carries the id
      (31, 'DUP', 'First', NULL, 31),
      (32, 'DUP ', 'Second', NULL, 32); -- same SMS name again: oldest wins
    INSERT INTO auto_approve_rules (id, account_override_id, max_amount, enabled, created_at, updated_at) VALUES
      (1, 4, '2.000', 1, 40, 40),
      (2, 30, '9.000', 0, 41, 41);      -- second approve on the same Rule, disabled: loses
    INSERT INTO auto_tag_rules (id, message_type_id, from_account, to_account, category, tags, created_at, updated_at) VALUES
      (5, 7, 'Card', 'SHOP', 'Takeout', NULL, 50, 50),
      (6, 7, 'Card', 'Supermart', NULL, '["x"]', 60, 61);
    INSERT INTO messages (id, bank_slug, sms_ts, received_at, sms_body, source, dedup_key, status, auto_approve_rule_id, created_at) VALUES
      (1, 'b', 't', 1, 's', 'webhook', 'k1', 'auto_approved', 1, 1),
      (2, 'b', 't', 1, 's', 'webhook', 'k2', 'approved', 2, 1),
      (3, 'b', 't', 1, 's', 'webhook', 'k3', 'pending_review', NULL, 1);
  `);
}

function apply0038(s: Database.Database) {
  migrate(drizzle(s), { migrationsFolder });
}

describe('migration 0038 (#278 rules)', () => {
  it('merges aliases, tag rules and approve onto one Rule per name', () => {
    const s = dbAt0037();
    seed(s);
    apply0038(s);

    const rules = s.prepare('SELECT * FROM rules ORDER BY id').all() as Record<string, unknown>[];
    expect(rules.map((r) => r.account_name)).toEqual(['SHOP', 'First', 'Second', 'Supermart']);
    const shop = rules[0];
    expect(shop).toMatchObject({ account_id: 18, auto_approve: 1, auto_approve_max_amount: '2.000' });
    expect(rules[3]).toMatchObject({ account_id: null, auto_approve: 0, auto_approve_max_amount: null, created_at: 60, updated_at: 61 });

    expect(s.prepare('SELECT id, rule_id, sms_name FROM rule_matches ORDER BY id').all()).toEqual([
      { id: 4, rule_id: shop.id, sms_name: 'OMAR' },
      { id: 30, rule_id: shop.id, sms_name: 'SALEM' },
      { id: 31, rule_id: rules[1].id, sms_name: 'DUP' },
    ]);
    expect(s.prepare('SELECT id, rule_id, message_type_id, from_account, category, tags FROM rule_tag_lines ORDER BY id').all()).toEqual([
      { id: 5, rule_id: shop.id, message_type_id: 7, from_account: 'Card', category: 'Takeout', tags: null },
      { id: 6, rule_id: rules[3].id, message_type_id: 7, from_account: 'Card', category: null, tags: '["x"]' },
    ]);

    // Both old approve ids land on SHOP's Rule; the untouched row stays null.
    expect(s.prepare('SELECT id, auto_approve_rule_id FROM messages ORDER BY id').all()).toEqual([
      { id: 1, auto_approve_rule_id: shop.id },
      { id: 2, auto_approve_rule_id: shop.id },
      { id: 3, auto_approve_rule_id: null },
    ]);
    expect(s.pragma('foreign_key_check')).toEqual([]);
    expect(s.prepare("SELECT name FROM sqlite_master WHERE name IN ('account_overrides','auto_tag_rules','auto_approve_rules','__rule_remap')").all()).toEqual([]);
  });

  // #280 — old tag rules whose To differs only by spaces land on one Rule and
  // one (Rule, type, From) line; the migration aborted on the unique index.
  // They merge the way the old matcher combined them: category from the oldest
  // that sets one, tags unioned in id order.
  it('merges old tag rules whose To differs only by spaces into one line', () => {
    const s = dbAt0037();
    seed(s);
    s.exec(`
      INSERT INTO auto_tag_rules (id, message_type_id, from_account, to_account, category, tags, created_at, updated_at) VALUES
        (8, 7, 'Card', 'SHOP ', 'Other', '["y", " x "]', 80, 80),
        (9, 7, 'Card', ' SHOP', NULL, '["z","y"]', 90, 90),
        (10, 7, 'Card', 'Supermart ', 'Late', 'not json', 100, 100);
    `);
    apply0038(s);
    const shop = (s.prepare("SELECT id FROM rules WHERE account_name = 'SHOP'").get() as { id: number }).id;
    const supermart = (s.prepare("SELECT id FROM rules WHERE account_name = 'Supermart'").get() as { id: number }).id;
    expect(s.prepare('SELECT id, rule_id, message_type_id, from_account, category, tags FROM rule_tag_lines ORDER BY id').all()).toEqual([
      { id: 5, rule_id: shop, message_type_id: 7, from_account: 'Card', category: 'Takeout', tags: '["y","x","z"]' },
      { id: 6, rule_id: supermart, message_type_id: 7, from_account: 'Card', category: 'Late', tags: '["x"]' },
    ]);
  });

  it('points messages.auto_approve_rule_id at rules, enforced', () => {
    const s = dbAt0037();
    seed(s);
    apply0038(s);
    expect(() => s.prepare('UPDATE messages SET auto_approve_rule_id = 999 WHERE id = 3').run()).toThrow(/FOREIGN KEY/);
  });

  it('keeps one any-From tag line per Rule and type, and cascades a Rule delete', () => {
    const s = dbAt0037();
    seed(s);
    apply0038(s);
    const add = s.prepare('INSERT INTO rule_tag_lines (rule_id, message_type_id, from_account, category, created_at, updated_at) VALUES (4, 7, NULL, ?, 1, 1)');
    add.run('a');
    expect(() => add.run('b')).toThrow(/UNIQUE/);
    s.prepare('DELETE FROM rules WHERE id = 4').run();
    expect(s.prepare('SELECT count(*) n FROM rule_tag_lines WHERE rule_id = 4').get()).toEqual({ n: 0 });
  });
});
