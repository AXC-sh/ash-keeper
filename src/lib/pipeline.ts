import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db as defaultDb, type AppDb } from '../db/index.js';
import { banks, ignoreRules, messageTypes, messages, MANUAL_BANK_SLUG } from '../db/schema.js';
import { broadcastMessage } from './sse.js';
import { classify, type IgnoreRuleRow, type MessageTypeRow } from './classify.js';
import { applyAutoTagRules } from './auto-tag.js';
import { autoPostMessage } from './actions.js';
import { applyAutoApproveRule } from './auto-approve.js';
import { normalizeExtractedDate } from './firefly.js';
import { isLiveDuplicate } from './dedup.js';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';

dayjs.extend(utc);
dayjs.extend(timezone);

export interface WebhookPayload {
  bank: string;
  ts: string;
  sms: string;
  sender?: string;
}

export type IngestResult =
  | { outcome: 'duplicate' }
  | { outcome: 'ignored'; messageId: number }
  | { outcome: 'pending_triage'; messageId: number }
  | { outcome: 'pending_review'; messageId: number; typeId: number }
  | { outcome: 'auto_approved'; messageId: number; typeId: number };

// New finding #6 — isManual only changes the stored `source` tag (so the UI
// can flag these rows) and where the row got submitted from. Everything
// else — dedup, classification, auto-post — behaves identically to a real
// webhook message: a manually-entered message is real data the user is
// keying in by hand (e.g. an SMS Tasker missed), not throwaway test input,
// so it gets the same duplicate protection and the same auto-approve
// behavior as any other message.
export async function ingest(
  payload: WebhookPayload,
  deps: { db: AppDb } = { db: defaultDb },
  opts: { isManual?: boolean } = {},
): Promise<IngestResult> {
  const { db } = deps;
  const source = opts.isManual ? 'manual' : 'webhook';

  // §7.1 step 2 — bank lookup (direct, not regex)
  const bank = db.select().from(banks).where(eq(banks.slug, payload.bank)).get();
  // HDD-TODO #217 — the reserved manual-transaction bank never takes SMS.
  if (!bank || bank.slug === MANUAL_BANK_SLUG) {
    throw new BankNotFoundError(payload.bank);
  }

  // §7.1 step 3 — optional sender integrity check (flag only, never blocks)
  if (payload.sender) {
    const senderOk = new RegExp(bank.senderMatch).test(payload.sender);
    if (!senderOk) {
      console.warn(`[pipeline] sender mismatch for bank=${payload.bank} sender=${payload.sender}`);
    }
  }

  // Rules/types are loaded up front (read-only, independent of dedup) because
  // a manual entry with no caller-supplied ts (HDD-TODO #52/#62) needs them
  // to attempt date extraction from the sms body before ts — and therefore
  // the dedup key, which is derived from ts — can be computed at all.
  const rules = db.select().from(ignoreRules).where(eq(ignoreRules.bankSlug, payload.bank)).all();
  const types = db.select().from(messageTypes).where(eq(messageTypes.bankSlug, payload.bank)).all();

  // HDD-TODO #52/#62 — the manual-message route sends '' when the user
  // left the dialog's Date field empty (#277). Previously this defaulted
  // all the way to `new Date().toISOString()` at the route layer, which (a)
  // always used "now" even when the pasted SMS body itself stated the real
  // transaction date/time, and (b) produced a `.mmmZ`-suffixed string that
  // isn't the `+HH:MM`-offset format assumed everywhere else (WebhookPayload
  // docs, classify.ts, buildTransactionPayload's `smsTs.slice(-6)`) — that
  // mismatch is what corrupted a real message's Firefly `date` field into
  // "2031-07-23T15:56:002.592Z" (the last 6 chars of a `.toISOString()`
  // output are milliseconds+Z, not an offset) and got the post rejected
  // (422). Deriving ts here, before dedup/classify, fixes both: a real
  // extractable date wins over "now", and the fallback is now built in the
  // same offset convention as a real webhook/Tasker payload.
  const ts = opts.isManual && !payload.ts
    ? deriveManualTs(payload.sms, rules, types)
    : payload.ts;

  // §7.1 step 4 — dedup. HDD-TODO #104 — excludes 'staged' (uncommitted
  // bulk-import) rows via the shared isLiveDuplicate helper (dedup.ts),
  // same predicate bulk-import.ts and import/commit.ts use — without this,
  // a live webhook message whose dedupKey collides with a not-yet-committed
  // staged row is silently dropped as a false duplicate.
  const dedupKey = computeDedupKey(payload.bank, ts, payload.sms);
  if (isLiveDuplicate(db, dedupKey)) {
    return { outcome: 'duplicate' };
  }

  const now = Date.now();
  const rawPayload = JSON.stringify({ ...payload, ts });

  // §7.1 steps 5–7 — ignore rules, type matching, triage fallback
  const classification = classify(payload.sms, rules, types, ts);

  if (classification.outcome === 'ignored') {
    const [row] = db.insert(messages).values({
      bankSlug: payload.bank,
      smsTs: ts,
      receivedAt: now,
      smsBody: payload.sms,
      source,
      dedupKey,
      rawPayload,
      status: 'ignored',
      createdAt: now,
    }).returning({ id: messages.id }).all();
    broadcastMessage({ type: 'message:new', id: row.id, status: 'ignored' });
    return { outcome: 'ignored', messageId: row.id };
  }

  if (classification.outcome === 'pending_review' || classification.outcome === 'auto_approved') {
    const { typeId, extracted, tokenValues } = classification;
    // #277 — the Add message dialog's filled Date field wins over the SMS's
    // own date/time, so History (smsTs) and Firefly (extracted) agree.
    const typedTs = opts.isManual && payload.ts ? payload.ts : null;
    const [row] = db.insert(messages).values({
      bankSlug: payload.bank,
      smsTs: ts,
      receivedAt: now,
      smsBody: payload.sms,
      source,
      dedupKey,
      rawPayload,
      status: classification.outcome,
      typeId,
      extractedAmount: extracted.amount,
      extractedCurrency: extracted.currency,
      extractedFromAccount: extracted.from_account,
      extractedCard: extracted.card,
      extractedDate: typedTs ? typedTs.slice(0, 10) : extracted.date,
      extractedTime: typedTs ? typedTs.slice(11, 16) : extracted.time,
      extractedAvailableBalance: extracted.available_balance,
      extractedToAccount: extracted.to_account,
      // Dynamic-token Phase B — null (not '{}') when no token spans matched, same
      // "empty is null" convention as the rest of this table's optional text
      // columns.
      tokenValues: Object.keys(tokenValues).length > 0 ? JSON.stringify(tokenValues) : null,
      createdAt: now,
    }).returning({ id: messages.id }).all();
    // HDD-TODO #256 — an auto-approve rule on the row's alias promotes it
    // before auto-tag, so it then posts exactly like a template auto-approve.
    const status = classification.outcome === 'pending_review' && applyAutoApproveRule(row.id, { db })
      ? 'auto_approved'
      : classification.outcome;
    // Auto-tag rules — must stay ABOVE both the broadcast and the auto-post
    // branch below: after the broadcast, a fast client refetch can read the
    // pre-seed row; after the auto-post, an auto-approved transaction
    // reaches Firefly with no category/tags, fixable only by an
    // edit-posted round trip.
    applyAutoTagRules(row.id, { db }); // no-op unless a rule matches and the field is empty
    broadcastMessage({ type: 'message:new', id: row.id, status });

    if (status === 'auto_approved') {
      // §6 — unattended post, no human review. Never let a Firefly hiccup
      // fail ingestion: the message is already durably stored either way.
      // autoPostMessage broadcasts its own 'message:update' with the real
      // final status (auto_approved+txn_id, or post_failed).
      try {
        await autoPostMessage(row.id, { db });
      } catch (err) {
        console.warn(`[pipeline] auto-post failed for message ${row.id}:`, err);
      }
    }

    return { outcome: status, messageId: row.id, typeId };
  }

  // pending_triage
  const [row] = db.insert(messages).values({
    bankSlug: payload.bank,
    smsTs: ts,
    receivedAt: now,
    smsBody: payload.sms,
    source,
    dedupKey,
    rawPayload,
    status: 'pending_triage',
    createdAt: now,
  }).returning({ id: messages.id }).all();

  broadcastMessage({ type: 'message:new', id: row.id, status: 'pending_triage' });
  return { outcome: 'pending_triage', messageId: row.id };
}

// HDD-TODO #52/#62 — used only for manual entries with no caller-supplied
// ts (#277: the dialog's optional Date field was left empty). Runs a *raw*
// classify() pass (no receivedTs arg) purely to see whether the pattern
// itself tagged a date/time in the pasted sms — receivedTs isn't passed so
// it can't paper over "nothing was extracted" with a fallback. A tagged date
// becomes the message's smsTs (with the current Amman time when no time was
// tagged); otherwise "now" in Amman. #277 — "now" is Amman wall-clock via
// dayjs's Intl-backed tz (same as bulk-import.ts), never the server's own
// zone: the CT runs UTC, and labelling its clock "+03:00" made it 3 h early.
// Output keeps the YYYY-MM-DDTHH:MM:SS+03:00 convention
// (.claude/skills/manual-ts-offset-convention).
export function deriveManualTs(
  sms: string,
  rules: IgnoreRuleRow[],
  types: MessageTypeRow[],
): string {
  const raw = classify(sms, rules, types);
  const now = dayjs().tz('Asia/Amman');

  let datePart: string | null = null;
  let timePart: string | null = null;
  if (raw.outcome === 'pending_review' || raw.outcome === 'auto_approved') {
    datePart = raw.extracted.date ? normalizeExtractedDate(raw.extracted.date) : null;
    if (datePart && raw.extracted.time && /^\d{2}:\d{2}$/.test(raw.extracted.time)) {
      timePart = raw.extracted.time;
    }
  }

  if (datePart) return `${datePart}T${timePart ?? now.format('HH:mm')}:00${now.format('Z')}`;
  return now.format('YYYY-MM-DDTHH:mm:ssZ');
}

function computeDedupKey(bankSlug: string, ts: string, body: string): string {
  // Unit separators prevent cross-field collisions via crafted input
  return createHash('sha256')
    .update(`${bankSlug}\x1f${ts}\x1f${body}`)
    .digest('hex');
}

export class BankNotFoundError extends Error {
  constructor(public readonly slug: string) {
    super(`Unknown bank: ${slug}`);
  }
}
