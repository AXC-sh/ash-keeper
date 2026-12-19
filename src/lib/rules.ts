import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { AppDb } from '../db/index.js';
import { rules, ruleMatches, ruleTagLines, dynamicTokens, messages, messageTypes } from '../db/schema.js';
import type { AccountOverrideRow } from './resolve-accounts.js';
import type { AutoTagRuleRow } from './auto-tag.js';
import { compileSmsName } from './sms-name.js';
import { isYourAccount, type AccountTypeIndex } from './account-kinds.js';
import { parseTags } from './tags.js';
import { normalizeNewRule, type NormalizedRuleFields } from './auto-tag-rules.js';

// #278 — Rules: one card per alias / target account (rules), the SMS names
// that become it (rule_matches), its auto tag lines (rule_tag_lines) and its
// auto approve. This file owns loading them for the resolver/matchers, the
// empty-Rule auto-delete (Q7), Rule delete and token usage (Q9).

export { compileSmsName };

type Db = Pick<AppDb, 'select' | 'update' | 'delete'>;

export function loadTokenShapes(db: Db): Map<string, string> {
  return new Map(db.select({ name: dynamicTokens.name, shape: dynamicTokens.shape }).from(dynamicTokens).all()
    .map((t) => [t.name, t.shape]));
}

// The alias rows resolveMessageAccounts takes, in match-id order (Q9's "oldest pattern").
export function loadAliases(db: Db): AccountOverrideRow[] {
  const tokens = loadTokenShapes(db);
  return db.select({
    id: ruleMatches.id,
    ruleId: rules.id,
    originalAccountName: ruleMatches.smsName,
    overrideAccountName: rules.accountName,
    overrideAccountId: rules.accountId,
  })
    .from(ruleMatches)
    .innerJoin(rules, eq(ruleMatches.ruleId, rules.id))
    .orderBy(asc(ruleMatches.id))
    .all()
    .map((a) => ({ ...a, pattern: compileSmsName(a.originalAccountName, tokens) }));
}

// The auto-tag matcher's rows: a tag line's To is its Rule's name.
export function loadTagLines(db: Db): AutoTagRuleRow[] {
  return db.select({
    id: ruleTagLines.id,
    ruleId: ruleTagLines.ruleId,
    messageTypeId: ruleTagLines.messageTypeId,
    fromAccount: ruleTagLines.fromAccount,
    toAccount: rules.accountName,
    category: ruleTagLines.category,
    tags: ruleTagLines.tags,
  })
    .from(ruleTagLines)
    .innerJoin(rules, eq(ruleTagLines.ruleId, rules.id))
    .orderBy(asc(ruleTagLines.id))
    .all();
}

// Messages whose trail changed, for the caller to broadcast once committed.
export type ChangedMessage = { id: number; status: string };

// Deleting a Rule = today's auto-approve entry delete (owner decision kept,
// #278 #8): rows it approved keep their transaction and status but lose the
// pointer; its unposted post_failed rows go back to Review with the failed
// attempt's fields cleared. Matches and tag lines go by ON DELETE CASCADE.
// Run inside the caller's transaction.
export function deleteRule(tx: Db, id: number): ChangedMessage[] {
  const toReview = tx.update(messages)
    .set({
      status: 'pending_review', autoApproveRuleId: null,
      fireflyPostError: null, fireflyRequestPayload: null, fireflyResponseStatus: null, fireflyResponseBody: null,
    })
    .where(and(eq(messages.autoApproveRuleId, id), eq(messages.status, 'post_failed'), isNull(messages.fireflyTransactionId)))
    .returning({ id: messages.id, status: messages.status }).all();
  const rest = tx.update(messages).set({ autoApproveRuleId: null }).where(eq(messages.autoApproveRuleId, id))
    .returning({ id: messages.id, status: messages.status }).all();
  tx.delete(rules).where(eq(rules.id, id)).run();
  return [...toReview, ...rest];
}

// Q7 (owner): "Empty cards disappear on their own" — a Rule with
// no SMS names, no tag lines and auto approve off. Returns the changed
// messages when it was deleted, null when the Rule is still in use (or gone).
export function deleteRuleIfEmpty(tx: Db, id: number): ChangedMessage[] | null {
  const rule = tx.select({ autoApprove: rules.autoApprove }).from(rules).where(eq(rules.id, id)).get();
  if (!rule || rule.autoApprove) return null;
  if (tx.select({ id: ruleMatches.id }).from(ruleMatches).where(eq(ruleMatches.ruleId, id)).get()) return null;
  if (tx.select({ id: ruleTagLines.id }).from(ruleTagLines).where(eq(ruleTagLines.ruleId, id)).get()) return null;
  return deleteRule(tx, id);
}

// Message types going away take their tag lines with them (no DB cascade on
// that FK); Rules left empty go too (Q7).
export function deleteTagLinesOfTypes(tx: Db, typeIds: number[]): ChangedMessage[] {
  if (typeIds.length === 0) return [];
  const ruleIds = [...new Set(tx.delete(ruleTagLines).where(inArray(ruleTagLines.messageTypeId, typeIds))
    .returning({ ruleId: ruleTagLines.ruleId }).all().map((l) => l.ruleId))];
  return ruleIds.flatMap((id) => deleteRuleIfEmpty(tx, id) ?? []);
}

// Q9: "A token in use can't be deleted (you're told which Rule uses it)".
export function tokenUsers(db: Db, name: string): { ruleName: string; smsName: string }[] {
  const ref = `{${name}}`;
  return db.select({ ruleName: rules.accountName, smsName: ruleMatches.smsName })
    .from(ruleMatches).innerJoin(rules, eq(ruleMatches.ruleId, rules.id)).orderBy(asc(ruleMatches.id)).all()
    .filter((m) => m.smsName.includes(ref));
}

export function tokenInUseMessage(name: string, users: { ruleName: string; smsName: string }[]): string {
  const u = users[0];
  return `Token "${name}" is used by Rule "${u.ruleName}" (SMS name "${u.smsName}")`
    + (users.length > 1 ? ` and ${users.length - 1} more` : '');
}

// #280 (owner, T1): "Before saving the token, a confirm lists the SMS names
// that will start matching as patterns; Yes saves, No leaves everything as it
// is." A token named `name` (created, or renamed to) turns every SMS name
// holding {name} into a pattern: without confirm, a JSON 409 lists them.
export function tokenPatternConfirm(db: Db, name: string, confirmed: boolean): Response | null {
  const users = confirmed ? [] : tokenUsers(db, name);
  if (users.length === 0) return null;
  const n = users.length;
  return new Response(JSON.stringify({
    error: `Token "${name}" would make ${n === 1 ? '1 SMS name match as a pattern' : `${n} SMS names match as patterns`}`,
    confirmNeeded: true,
    smsNames: users,
  }), { status: 409, headers: { 'Content-Type': 'application/json' } });
}

// #278 (owner): "Rewrite the SMS names" on a token rename —
// {old} becomes {new} in every Rule SMS name. Returns the clash when a
// rewritten name is already held (SMS names are unique), else null.
export function renameTokenInSmsNames(tx: Db, oldName: string, newName: string): RouteError | null {
  const clash = tokenRenameClash(tx, oldName, newName);
  if (clash) return clash;
  const from = `{${oldName}}`;
  const to = `{${newName}}`;
  for (const m of matchesUsing(tx, from)) {
    tx.update(ruleMatches).set({ smsName: m.smsName.split(from).join(to) }).where(eq(ruleMatches.id, m.id)).run();
  }
  return null;
}

// The check half of renameTokenInSmsNames, for the route to run before its confirm (#280).
export function tokenRenameClash(db: Db, oldName: string, newName: string): RouteError | null {
  const from = `{${oldName}}`;
  const to = `{${newName}}`;
  const users = matchesUsing(db, from);
  const renamedFrom = new Map<string, string>();
  for (const m of users) {
    const renamed = m.smsName.split(from).join(to);
    const owner = smsNameOwner(db, renamed);
    if (owner) return { status: 409, error: `Renaming would turn SMS name "${m.smsName}" into "${renamed}", which Rule "${owner.ruleName}" already has` };
    // #280: two rewritten names can also land on the same name.
    const twin = renamedFrom.get(renamed);
    if (twin !== undefined) return { status: 409, error: `Renaming would turn SMS names "${twin}" and "${m.smsName}" both into "${renamed}"` };
    renamedFrom.set(renamed, m.smsName);
  }
  return null;
}

function matchesUsing(db: Db, ref: string) {
  return db.select({ id: ruleMatches.id, smsName: ruleMatches.smsName }).from(ruleMatches).all()
    .filter((m) => m.smsName.includes(ref));
}

// Which Rule already holds this SMS name (unique across Rules).
export function smsNameOwner(db: Db, smsName: string): { ruleId: number; ruleName: string } | undefined {
  return db.select({ ruleId: rules.id, ruleName: rules.accountName })
    .from(ruleMatches).innerJoin(rules, eq(ruleMatches.ruleId, rules.id))
    .where(eq(ruleMatches.smsName, smsName)).get();
}

// GET /api/rules shape. myAccount (Q6, owner): the Rule's name or
// id is one of your asset/liability accounts in Firefly; null when Firefly's
// account list is unavailable. Kind is computed, never stored.
export function listRules(db: Db, index: AccountTypeIndex | null, onlyId?: number) {
  const ruleRows = db.select().from(rules).where(onlyId === undefined ? undefined : eq(rules.id, onlyId)).orderBy(asc(rules.accountName)).all();
  const tokens = loadTokenShapes(db);
  const matchRows = db.select({ id: ruleMatches.id, ruleId: ruleMatches.ruleId, smsName: ruleMatches.smsName, createdAt: ruleMatches.createdAt })
    .from(ruleMatches).orderBy(asc(ruleMatches.id)).all()
    .map((m) => ({ ...m, isPattern: compileSmsName(m.smsName, tokens) !== null }));
  const lineRows = db.select({
    id: ruleTagLines.id, ruleId: ruleTagLines.ruleId, messageTypeId: ruleTagLines.messageTypeId,
    typeName: messageTypes.name, bankSlug: messageTypes.bankSlug, fromAccount: ruleTagLines.fromAccount,
    category: ruleTagLines.category, tags: ruleTagLines.tags, createdAt: ruleTagLines.createdAt, updatedAt: ruleTagLines.updatedAt,
  }).from(ruleTagLines).leftJoin(messageTypes, eq(ruleTagLines.messageTypeId, messageTypes.id)).orderBy(asc(ruleTagLines.id)).all();
  return ruleRows.map((r) => {
    const matches = matchRows.filter((m) => m.ruleId === r.id).map(({ ruleId: _r, ...m }) => m);
    const tagLines = lineRows.filter((l) => l.ruleId === r.id).map(({ ruleId: _r, tags, ...l }) => ({ ...l, tags: parseTags(tags) }));
    return {
      ...r,
      matches,
      tagLines,
      kind: { alias: matches.length > 0, tag: tagLines.length > 0, approve: r.autoApprove },
      myAccount: index ? isYourAccount(r.accountName, index, r.accountId) : null,
    };
  });
}

// Route helpers (POST /api/rules, /api/rules/[id]/tag-lines…). Errors are
// { status, error } for a text/plain reply.
export type RouteError = { status: number; error: string };

export function smsNameConflict(db: Db, smsName: string): RouteError | null {
  const owner = smsNameOwner(db, smsName);
  return owner ? { status: 409, error: `SMS name "${smsName}" already belongs to Rule "${owner.ruleName}"` } : null;
}

// One tag line per Rule, type and From (null From = any), as the unique index.
export function tagLineConflict(db: Db, ruleId: number, messageTypeId: number, fromAccount: string | null, exceptId?: number): RouteError | null {
  const hit = db.select({ id: ruleTagLines.id }).from(ruleTagLines).where(and(
    eq(ruleTagLines.ruleId, ruleId),
    eq(ruleTagLines.messageTypeId, messageTypeId),
    sql`coalesce(${ruleTagLines.fromAccount}, '') = ${fromAccount ?? ''}`,
  )).all().find((l) => l.id !== exceptId);
  return hit ? { status: 409, error: 'This Rule already has a tag line for that message type and From' } : null;
}

// SMS names and tag lines to add to a Rule: POST /api/rules (a new Rule) and
// PUT /api/rules/[id] (#280: the wizard joining an existing Rule, in one call).
export type RuleAdditions = { matches: string[]; tagLines: NormalizedRuleFields[] };

export function parseRuleAdditions(body: Record<string, unknown>): RuleAdditions | RouteError {
  if (body.matches !== undefined && !(Array.isArray(body.matches) && body.matches.every((m) => typeof m === 'string'))) {
    return { status: 400, error: 'matches must be an array of strings' };
  }
  const matches = [...new Set(((body.matches ?? []) as string[]).map((m) => m.trim()).filter(Boolean))];
  if (body.tagLines !== undefined && !Array.isArray(body.tagLines)) return { status: 400, error: 'tagLines must be an array' };
  const tagLines: NormalizedRuleFields[] = [];
  for (const raw of (body.tagLines ?? []) as unknown[]) {
    const line = normalizeNewRule((raw ?? {}) as Record<string, unknown>);
    if ('error' in line) return { status: 400, error: line.error };
    tagLines.push(line);
  }
  return { matches, tagLines };
}

// ruleId: the existing Rule they join (its own tag lines count), none for a new Rule.
export function ruleAdditionsConflict(db: Db, adds: RuleAdditions, ruleId?: number): RouteError | null {
  for (const m of adds.matches) {
    const e = smsNameConflict(db, m);
    if (e) return e;
  }
  const seen = new Set<string>();
  for (const l of adds.tagLines) {
    const e = messageTypeMissing(db, l.messageTypeId)
      ?? (ruleId === undefined ? null : tagLineConflict(db, ruleId, l.messageTypeId, l.fromAccount));
    if (e) return e;
    const key = `${l.messageTypeId}\n${l.fromAccount ?? ''}`;
    if (seen.has(key)) return { status: 409, error: 'Two tag lines for the same message type and From' };
    seen.add(key);
  }
  return null;
}

// Run inside the caller's transaction, after ruleAdditionsConflict.
export function insertRuleAdditions(tx: Pick<AppDb, 'insert'>, ruleId: number, adds: RuleAdditions, now: number): void {
  for (const smsName of adds.matches) tx.insert(ruleMatches).values({ ruleId, smsName, createdAt: now }).run();
  for (const l of adds.tagLines) tx.insert(ruleTagLines).values({ ...l, ruleId, createdAt: now, updatedAt: now }).run();
}

export function messageTypeMissing(db: Db, messageTypeId: number): RouteError | null {
  return db.select({ id: messageTypes.id }).from(messageTypes).where(eq(messageTypes.id, messageTypeId)).get()
    ? null : { status: 404, error: `Message type ${messageTypeId} not found` };
}
