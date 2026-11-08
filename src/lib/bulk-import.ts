import AdmZip from 'adm-zip';
import { createHash } from 'node:crypto';
import { eq, ne } from 'drizzle-orm';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import { db as defaultDb, type AppDb } from '../db/index.js';
import { banks, messages, messageTypes, ignoreRules, importBatches, MANUAL_BANK_SLUG } from '../db/schema.js';
import { classify } from './classify.js';
import { isLiveDuplicate } from './dedup.js';

dayjs.extend(utc);
dayjs.extend(timezone);

// HDD-TODO #74/#102 — `entry.date` is a real epoch-ms instant (the Android
// SMS provider's own `date` column, UTC, from the SMS Import/Export archive
// — see docs/PRD.md §7.4/§10.16), not "now", so this can't reuse
// `pipeline.ts`'s `deriveManualTs` (which labels the server's own current
// wall-clock). It must instead render that instant as Amman wall-clock time
// with a real `+HH:MM` offset — the same shape every other smsTs producer in
// the codebase uses (`.claude/skills/manual-ts-offset-convention/SKILL.md`),
// not the `.mmmZ` shape `new Date(dateMs).toISOString()` used to produce.
// Jordan has used a fixed +03:00 offset year-round (no DST) since Oct 2022,
// so this is equivalent to hardcoding "+03:00" the way tasker-export.ts and
// deriveManualTs do, but computed via dayjs's Intl-backed timezone plugin
// rather than hand-rolled UTC-offset arithmetic.
function formatSmsTsFromEpoch(dateMs: number): string {
  return dayjs(dateMs).tz('Asia/Amman').format('YYYY-MM-DDTHH:mm:ssZ');
}

export interface BulkImportResult {
  batchId: number;
  totalParsed: number;
  totalStaged: number;
}

interface NdjsonEntry {
  address?: string;
  sender?: string;
  body?: string;
  date?: number;
}

export function processBulkImport(
  fileBuffer: Buffer,
  filename: string,
  deps: { db: AppDb } = { db: defaultDb },
): BulkImportResult {
  const { db } = deps;

  // Unzip — extract messages.ndjson
  const zip = new AdmZip(fileBuffer);
  const entry = zip.getEntry('messages.ndjson');
  if (!entry) throw new Error('messages.ndjson not found in archive');
  const ndjson = entry.getData().toString('utf8');

  const allBanks = db.select().from(banks).where(ne(banks.slug, MANUAL_BANK_SLUG)).all();

  // Load ignore rules and message types per bank for preview classification
  const rulesMap: Record<string, Array<{ pattern: string }>> = {};
  const typesMap: Record<string, Array<{
    id: number; pattern: string; fieldMap: unknown;
    autoApprove: boolean;
  }>> = {};
  for (const bank of allBanks) {
    rulesMap[bank.slug] = db.select({ pattern: ignoreRules.pattern })
      .from(ignoreRules).where(eq(ignoreRules.bankSlug, bank.slug)).all();
    typesMap[bank.slug] = db.select().from(messageTypes)
      .where(eq(messageTypes.bankSlug, bank.slug)).all();
  }

  const now = Date.now();

  return db.transaction((tx) => {
    const [batchRow] = tx.insert(importBatches).values({
      filename,
      uploadedAt: now,
      totalParsed: 0,
      totalStaged: 0,
    }).returning({ id: importBatches.id }).all();
    const batchId = batchRow.id;

    let totalParsed = 0;
    let totalStaged = 0;
    const seenKeys = new Set<string>();

    for (const line of ndjson.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      let entry: NdjsonEntry;
      try {
        entry = JSON.parse(trimmed) as NdjsonEntry;
      } catch {
        continue;
      }

      const senderRaw = entry.address ?? entry.sender;
      const body = entry.body;
      const dateMs = entry.date;
      if (!senderRaw || !body || !dateMs) continue;

      totalParsed++;

      const matchedBank = allBanks.find(b => new RegExp(b.senderMatch).test(senderRaw));
      if (!matchedBank) continue;

      const smsTs = formatSmsTsFromEpoch(dateMs);
      const dedupKey = computeDedupKey(matchedBank.slug, smsTs, body);

      // Skip in-batch duplicates
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);

      // Check for existing non-staged row with this key → preview_duplicate
      const previewDuplicate = isLiveDuplicate(tx, dedupKey);

      // Preview classification (type + ignore)
      const cls = classify(body, rulesMap[matchedBank.slug] ?? [], typesMap[matchedBank.slug] ?? [], smsTs);
      const previewIgnore = cls.outcome === 'ignored';
      const typeId = (cls.outcome === 'pending_review' || cls.outcome === 'auto_approved')
        ? cls.typeId : null;
      const extracted = (cls.outcome === 'pending_review' || cls.outcome === 'auto_approved')
        ? cls.extracted : null;
      const tokenValues = (cls.outcome === 'pending_review' || cls.outcome === 'auto_approved')
        ? cls.tokenValues : null;

      tx.insert(messages).values({
        bankSlug: matchedBank.slug,
        smsTs,
        receivedAt: now,
        smsBody: body,
        source: 'bulk_import',
        importBatchId: batchId,
        dedupKey,
        status: 'staged',
        previewDuplicate,
        previewIgnore,
        typeId,
        extractedAmount: extracted?.amount,
        extractedCurrency: extracted?.currency,
        extractedFromAccount: extracted?.from_account,
        extractedToAccount: extracted?.to_account,
        extractedCard: extracted?.card,
        extractedDate: extracted?.date,
        extractedTime: extracted?.time,
        extractedAvailableBalance: extracted?.available_balance,
        tokenValues: tokenValues && Object.keys(tokenValues).length > 0 ? JSON.stringify(tokenValues) : null,
        createdAt: now,
      }).run();

      totalStaged++;
    }

    tx.update(importBatches)
      .set({ totalParsed, totalStaged })
      .where(eq(importBatches.id, batchId))
      .run();

    return { batchId, totalParsed, totalStaged };
  });
}

function computeDedupKey(bankSlug: string, ts: string, body: string): string {
  return createHash('sha256')
    .update(`${bankSlug}\x1f${ts}\x1f${body}`)
    .digest('hex');
}
