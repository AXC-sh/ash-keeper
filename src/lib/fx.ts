import { eq } from 'drizzle-orm';
import { type AppDb } from '../db/index.js';
import { settings, currencyOverrides } from '../db/schema.js';

// The user-editable currency-overrides registry (rawText → isoCode) —
// replaces firefly.ts's old hardcoded ARABIC_CURRENCY map (HDD-TODO #154/
// currency overrides feature). Exported (not actions.ts-local) since
// actions.ts's post/preview paths and the Review/History pages all need it,
// and actions.ts already imports from fx.ts — avoids a circular import
// the other way around. Fetched fresh per call (small table, low-
// concurrency single-writer DB) rather than cached, so a Settings edit
// takes effect on the very next call with no restart.
export function loadCurrencyOverrides(db: AppDb): Record<string, string> {
  const rows = db.select().from(currencyOverrides).all();
  return Object.fromEntries(rows.map((r) => [r.rawText, r.isoCode]));
}

// Item 16 — was a hardcoded 'JOD' constant (single-tenant assumption, no
// settings field existed per PRD §6/§15). Now reads settings.preferredCurrency,
// falling back to 'JOD' if the row doesn't exist yet (fresh DB, pre-migration).
export function getBaseCurrency(db: AppDb): string {
  const row = db.select({ preferredCurrency: settings.preferredCurrency }).from(settings).where(eq(settings.id, 1)).get();
  return row?.preferredCurrency ?? 'JOD';
}
