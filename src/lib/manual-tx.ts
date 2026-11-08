// HDD-TODO #217 — manual transactions: cash with no SMS. A manual
// transaction is a normal `messages` row (so Review/History, Approve,
// edit-posted, Resync, delete and send-back all keep working) that skips
// classification entirely:
//   - source 'manual_tx', typeId null, smsBody '' (no SMS exists);
//   - bankSlug MANUAL_BANK_SLUG, a reserved banks row (created on first use
//     below) because messages.bank_slug is NOT NULL + FK (making it nullable
//     would need a full messages-table rebuild);
//   - messages.direction/description stand in for the type's direction and
//     description template;
//   - From/To live in manualFromAccount/manualToAccount — resolve-accounts'
//     tier 0 — so the Edit popup's account picker edits them unchanged;
//   - amount/currency/base amount/date/time/category/tags/note use the same
//     columns an SMS row uses, so the payload builder needs no new branch.
// Posting goes through approveMessage — there is no second Firefly path.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db as defaultDb, type AppDb } from '../db/index.js';
import { MANUAL_BANK_SLUG, banks, manualTxTemplates, messages, settings } from '../db/schema.js';
import { listAccounts, type FireflyAccount } from './firefly.js';
import { getBaseCurrency } from './fx.js';
import { broadcastMessage } from './sse.js';
import { normalizeCategory, normalizeTags } from './auto-tag-rules.js';
import { approveMessage, FireflyPostFailedError } from './actions.js';

// Same literal offset as pipeline.ts's deriveManualTs and the Tasker
// export's own generated JS — see the manual-ts-offset-convention skill.
const MANUAL_TS_OFFSET = '+03:00';

const DIRECTIONS = ['withdrawal', 'deposit', 'transfer'] as const;
export type Direction = (typeof DIRECTIONS)[number];

// Account types Firefly never auto-creates and that may sit on the "own"
// side of a transaction. Live type strings, see firefly-api-response-shape §2.
const OWNED_ACCOUNT_TYPES = new Set(['asset', 'liabilities']);

// Which side(s) must name an existing own account, and which side's
// currency is "the account currency" (the first entry).
function ownedSides(direction: Direction): Array<'from' | 'to'> {
  if (direction === 'deposit') return ['to'];
  if (direction === 'transfer') return ['from', 'to'];
  return ['from'];
}

type Result<T> = { error: string } | T;

function optionalText(body: Record<string, unknown>, key: string): Result<{ value: string | null }> {
  const v = body[key];
  if (v === undefined || v === null) return { value: null };
  if (typeof v !== 'string') return { error: `${key} must be a string or null` };
  return { value: v.trim() || null };
}

function requiredText(body: Record<string, unknown>, key: string): Result<{ value: string }> {
  const r = optionalText(body, key);
  if ('error' in r) return r;
  if (r.value === null) return { error: `${key} is required` };
  return { value: r.value };
}

const AMOUNT_RE = /^\d+(\.\d+)?$/;

function optionalAmount(body: Record<string, unknown>, key: string): Result<{ value: string | null }> {
  const r = optionalText(body, key);
  if ('error' in r || r.value === null) return r;
  if (!AMOUNT_RE.test(r.value) || !/[1-9]/.test(r.value)) {
    return { error: `${key} must be a positive decimal string like "12.500"` };
  }
  return r;
}

function optionalCurrency(body: Record<string, unknown>, key: string): Result<{ value: string | null }> {
  const r = optionalText(body, key);
  if ('error' in r || r.value === null) return r;
  const code = r.value.toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return { error: `${key} must be a 3-letter ISO 4217 code` };
  return { value: code };
}

function optionalId(body: Record<string, unknown>, key: string): Result<{ value: number | null }> {
  const v = body[key] ?? null;
  if (v === null) return { value: null };
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? { value: v } : { error: `${key} must be a positive integer or null` };
}

function direction(body: Record<string, unknown>): Result<{ value: Direction }> {
  const v = body.direction;
  return typeof v === 'string' && (DIRECTIONS as readonly string[]).includes(v)
    ? { value: v as Direction }
    : { error: 'direction must be one of withdrawal, deposit, transfer' };
}

// ---- Templates -------------------------------------------------------------

export interface TemplateFields {
  name: string;
  direction: Direction;
  fromAccount: string | null;
  toAccount: string | null;
  amount: string | null;
  description: string | null;
  category: string | null;
  tags: string | null; // JSON text, same as the column
  note: string | null;
  currency: string | null;
}

// Validates a template body. partial=true (PUT) validates only the keys
// present; the caller merges over the stored row.
export function normalizeTemplate(body: Record<string, unknown>, partial = false): Result<Partial<TemplateFields>> {
  const out: Partial<TemplateFields> = {};
  const has = (k: string) => !partial || k in body;

  if (has('name')) {
    const r = requiredText(body, 'name');
    if ('error' in r) return r;
    out.name = r.value;
  }
  if (has('direction')) {
    const r = direction(body);
    if ('error' in r) return r;
    out.direction = r.value;
  }
  for (const key of ['fromAccount', 'toAccount', 'description', 'note'] as const) {
    if (!has(key)) continue;
    const r = optionalText(body, key);
    if ('error' in r) return r;
    out[key] = r.value;
  }
  if (has('amount')) {
    const r = optionalAmount(body, 'amount');
    if ('error' in r) return r;
    out.amount = r.value;
  }
  if (has('currency')) {
    const r = optionalCurrency(body, 'currency');
    if ('error' in r) return r;
    out.currency = r.value;
  }
  if (has('category')) {
    const r = normalizeCategory(body.category);
    if ('error' in r) return r;
    out.category = r.category;
  }
  if (has('tags')) {
    const r = normalizeTags(body.tags);
    if ('error' in r) return r;
    out.tags = r.tags;
  }
  return out;
}

export function templateNameTaken(db: AppDb, name: string, exceptId?: number): boolean {
  const row = db.select({ id: manualTxTemplates.id }).from(manualTxTemplates)
    .where(eq(manualTxTemplates.name, name)).get();
  return !!row && row.id !== exceptId;
}

// ---- Transactions ----------------------------------------------------------

export interface ManualTxInput {
  direction: Direction;
  fromAccount: string;
  toAccount: string;
  // #262 — Firefly ids of the accounts picked from the live list (null: typed).
  fromAccountId: number | null;
  toAccountId: number | null;
  amount: string;
  currency: string | null;
  baseAmount: string | null;
  date: string; // YYYY-MM-DD, owner's wall clock
  time: string; // HH:MM
  description: string;
  category: string | null;
  tags: string | null; // JSON text
  note: string | null;
  sendToFirefly: boolean;
  saveAsTemplate: { name: string } | null;
}

export function normalizeManualTx(body: Record<string, unknown>): Result<ManualTxInput> {
  const dir = direction(body);
  if ('error' in dir) return dir;
  const from = requiredText(body, 'fromAccount');
  if ('error' in from) return from;
  const to = requiredText(body, 'toAccount');
  if ('error' in to) return to;
  const fromId = optionalId(body, 'fromAccountId');
  if ('error' in fromId) return fromId;
  const toId = optionalId(body, 'toAccountId');
  if ('error' in toId) return toId;
  const amount = optionalAmount(body, 'amount');
  if ('error' in amount) return amount;
  if (amount.value === null) return { error: 'amount is required' };
  const currency = optionalCurrency(body, 'currency');
  if ('error' in currency) return currency;
  const baseAmount = optionalAmount(body, 'baseAmount');
  if ('error' in baseAmount) return baseAmount;

  const date = typeof body.date === 'string' ? body.date : '';
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null;
  if (!parsed || isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    return { error: 'date must be a real date in YYYY-MM-DD form' };
  }
  const time = typeof body.time === 'string' ? body.time : '';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { error: 'time must be HH:MM (24-hour)' };

  const description = requiredText(body, 'description');
  if ('error' in description) return description;
  const note = optionalText(body, 'note');
  if ('error' in note) return note;
  const category = normalizeCategory(body.category);
  if ('error' in category) return category;
  const tags = normalizeTags(body.tags);
  if ('error' in tags) return tags;

  // Required, no default: an absent flag must never post real money.
  if (typeof body.sendToFirefly !== 'boolean') return { error: 'sendToFirefly must be true or false' };

  let saveAsTemplate: { name: string } | null = null;
  if (body.saveAsTemplate !== undefined && body.saveAsTemplate !== null) {
    const t = body.saveAsTemplate;
    const name = typeof t === 'object' && typeof (t as { name?: unknown }).name === 'string'
      ? (t as { name: string }).name.trim() : '';
    if (!name) return { error: 'saveAsTemplate.name is required' };
    saveAsTemplate = { name };
  }

  return {
    direction: dir.value,
    fromAccount: from.value,
    toAccount: to.value,
    fromAccountId: fromId.value,
    toAccountId: toId.value,
    amount: amount.value,
    currency: currency.value,
    baseAmount: baseAmount.value,
    date,
    time,
    description: description.value,
    category: category.category,
    tags: tags.tags,
    note: note.value,
    sendToFirefly: body.sendToFirefly,
    saveAsTemplate,
  };
}

export class ManualTxError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

export interface ManualTxResult {
  id: number;
  status: string;
  fireflyTransactionId: string | null;
  // Set when sendToFirefly was requested but the row did not post: the
  // Firefly error (status post_failed), or a precondition (Firefly not
  // configured, missing base amount) that left it in pending_review.
  error: string | null;
  // HDD-TODO #229 — Firefly's HTTP status (0 = unreachable) when the post failed at Firefly.
  fireflyStatus: number | null;
  templateId: number | null;
}

// Best-effort: null when Firefly is unconfigured or unreachable. Validation
// is then skipped and an unpostable row surfaces as post_failed on Approve,
// the same as any SMS row — the entry is never lost to a Firefly outage.
async function tryListAccounts(db: AppDb): Promise<FireflyAccount[] | null> {
  const cfg = db.select().from(settings).where(eq(settings.id, 1)).get();
  if (!cfg?.fireflyUrl || !cfg.fireflyToken) return null;
  try {
    return await listAccounts(cfg.fireflyUrl, cfg.fireflyToken);
  } catch {
    return null;
  }
}

export async function createManualTransaction(
  input: ManualTxInput,
  deps: { db: AppDb } = { db: defaultDb },
): Promise<ManualTxResult> {
  const { db } = deps;
  if (input.saveAsTemplate && templateNameTaken(db, input.saveAsTemplate.name)) {
    throw new ManualTxError(409, `A template named "${input.saveAsTemplate.name}" already exists`);
  }

  const accounts = await tryListAccounts(db);
  const named = { from: input.fromAccount, to: input.toAccount };
  const ids = { from: input.fromAccountId, to: input.toAccountId };
  const sides = ownedSides(input.direction);
  // #262 — a picked id must be that name's account; it then decides the side
  // (a same-named account of another kind is not it).
  const isNamed = (a: FireflyAccount, side: 'from' | 'to') =>
    ids[side] != null ? a.id === String(ids[side]) : a.name === named[side];
  if (accounts) {
    for (const side of ['from', 'to'] as const) {
      const picked = ids[side] != null ? accounts.find((a) => a.id === String(ids[side])) : null;
      if (picked === undefined || (picked && picked.name.trim() !== named[side])) {
        throw new ManualTxError(400, `The picked ${side === 'from' ? 'From' : 'To'} account (Firefly #${ids[side]}) is not "${named[side]}" in Firefly — pick it again`);
      }
    }
    for (const side of sides) {
      const ok = accounts.some((a) => isNamed(a, side) && OWNED_ACCOUNT_TYPES.has(a.type));
      if (!ok) {
        throw new ManualTxError(400,
          `"${named[side]}" is not an existing Firefly asset or liability account — a ${input.direction}'s ` +
          `${side === 'from' ? 'source' : 'destination'} must be one (Firefly only auto-creates expense/revenue accounts)`);
      }
    }
  }

  // "The account currency" is the own side's currency: the source for a
  // withdrawal/transfer, the destination for a deposit.
  const ownAccount = accounts?.find((a) => isNamed(a, sides[0]) && OWNED_ACCOUNT_TYPES.has(a.type));
  const accountCurrency = ownAccount?.currencyCode ?? getBaseCurrency(db);
  const currency = input.currency ?? accountCurrency;
  const foreign = currency !== accountCurrency;
  if (foreign && !input.baseAmount) {
    throw new ManualTxError(400, `baseAmount (in ${accountCurrency}) is required when the currency is ${currency}`);
  }

  const now = Date.now();
  const { id, templateId } = db.transaction((tx) => {
    // Ensured here rather than seeded by migration 0032: a running dev
    // server applied 0032 via HMR before a seed INSERT could be appended
    // (stale-dev-server-partial-migration skill), so the row can't be
    // assumed to exist. Idempotent; the '_' slug fails POST /api/banks'
    // slug regex, so no user bank can collide.
    tx.insert(banks).values({ slug: MANUAL_BANK_SLUG, displayName: 'Manual entry', senderMatch: '(?!)', createdAt: now })
      .onConflictDoNothing().run();
    let templateId: number | null = null;
    if (input.saveAsTemplate) {
      [{ id: templateId }] = tx.insert(manualTxTemplates).values({
        name: input.saveAsTemplate.name,
        direction: input.direction,
        fromAccount: input.fromAccount,
        toAccount: input.toAccount,
        amount: input.amount,
        description: input.description,
        category: input.category,
        tags: input.tags,
        note: input.note,
        currency: input.currency, // only an explicit override; null follows the account
        createdAt: now,
        updatedAt: now,
      }).returning({ id: manualTxTemplates.id }).all();
    }
    const [row] = tx.insert(messages).values({
      bankSlug: MANUAL_BANK_SLUG,
      smsTs: `${input.date}T${input.time}:00${MANUAL_TS_OFFSET}`,
      receivedAt: now,
      smsBody: '',
      source: 'manual_tx',
      // No dedup for manual transactions (owner decision): a unique key so
      // isLiveDuplicate can never match it against anything.
      dedupKey: `manual_tx:${randomUUID()}`,
      status: 'pending_review',
      direction: input.direction,
      description: input.description,
      extractedAmount: input.amount,
      extractedCurrency: currency,
      computedBaseAmount: foreign ? input.baseAmount : null,
      extractedDate: input.date,
      extractedTime: input.time,
      manualFromAccount: input.fromAccount,
      manualToAccount: input.toAccount,
      manualFromAccountId: input.fromAccountId,
      manualToAccountId: input.toAccountId,
      customNote: input.note,
      category: input.category,
      tags: input.tags,
      createdAt: now,
    }).returning({ id: messages.id }).all();
    return { id: row.id, templateId };
  });
  broadcastMessage({ type: 'message:new', id, status: 'pending_review' });

  let error: string | null = null;
  let fireflyStatus: number | null = null;
  if (input.sendToFirefly) {
    try {
      await approveMessage(id, { db });
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      if (err instanceof FireflyPostFailedError && err.fireflyStatus !== null) fireflyStatus = err.fireflyStatus;
    }
  }

  const final = db.select({ status: messages.status, fireflyTransactionId: messages.fireflyTransactionId })
    .from(messages).where(eq(messages.id, id)).get()!;
  return { id, status: final.status, fireflyTransactionId: final.fireflyTransactionId, error, fireflyStatus, templateId };
}
