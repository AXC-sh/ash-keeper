// Test-only fixtures for #278 Rules: build rules / rule_matches / rule_tag_lines
// rows the way the old account_overrides / auto_tag_rules / auto_approve_rules
// fixtures did. Not imported by app code.
import { eq } from 'drizzle-orm';
import type { AppDb } from '../db/index.js';
import { rules, ruleMatches, ruleTagLines } from '../db/schema.js';

type Db = Pick<AppDb, 'select' | 'insert' | 'update'>;

export function ensureRule(db: Db, accountName: string, accountId: number | null = null): number {
  const found = db.select({ id: rules.id }).from(rules).where(eq(rules.accountName, accountName)).get();
  if (found) {
    if (accountId !== null) db.update(rules).set({ accountId }).where(eq(rules.id, found.id)).run();
    return found.id;
  }
  return db.insert(rules).values({ accountName, accountId, createdAt: 1, updatedAt: 1 }).returning({ id: rules.id }).get().id;
}

// An alias: SMS name → Rule. Returns the match id (what AliasTrail.id holds).
export function addAlias(db: Db, smsName: string, ruleName: string, accountId: number | null = null): { ruleId: number; matchId: number } {
  const ruleId = ensureRule(db, ruleName, accountId);
  const matchId = db.insert(ruleMatches).values({ ruleId, smsName, createdAt: 1 }).returning({ id: ruleMatches.id }).get().id;
  return { ruleId, matchId };
}

export function addTagLine(db: Db, line: {
  messageTypeId: number; fromAccount: string | null; toAccount: string; category?: string | null; tags?: string | null;
}): number {
  const ruleId = ensureRule(db, line.toAccount);
  return db.insert(ruleTagLines).values({
    ruleId, messageTypeId: line.messageTypeId, fromAccount: line.fromAccount,
    category: line.category ?? null, tags: line.tags ?? null, createdAt: 1, updatedAt: 1,
  }).returning({ id: ruleTagLines.id }).get().id;
}

export function setAutoApprove(db: Db, ruleName: string, maxAmount: string | null, enabled = true): number {
  const ruleId = ensureRule(db, ruleName);
  db.update(rules).set({ autoApprove: enabled, autoApproveMaxAmount: maxAmount }).where(eq(rules.id, ruleId)).run();
  return ruleId;
}
