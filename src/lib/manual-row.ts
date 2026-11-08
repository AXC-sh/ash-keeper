// HDD-TODO #217 — client-safe helpers for manual-transaction rows. The
// constant mirrors MANUAL_BANK_SLUG in src/db/schema.ts; a client component
// must not import schema.ts (it pulls drizzle/better-sqlite3 into the
// bundle), same reasoning as tags.ts's parseTags move.

export const MANUAL_BANK_SLUG_CLIENT = '_manual';
export const MANUAL_ENTRY_LABEL = 'Manual entry';

// What the Message Type column / filter shows for a row: the type name, else
// the bank, with the reserved manual bank rendered as "Manual entry".
export function typeColumnLabel(m: { typeName: string | null; bankSlug: string }): string {
  return m.typeName ?? (m.bankSlug === MANUAL_BANK_SLUG_CLIENT ? MANUAL_ENTRY_LABEL : m.bankSlug);
}

export function isManualTxRow(m: { source?: string | null }): boolean {
  return m.source === 'manual_tx';
}

// Row shape of GET /api/manual-tx-templates (tags is raw JSON text).
export interface ManualTxTemplate {
  id: number;
  name: string;
  direction: 'withdrawal' | 'deposit' | 'transfer';
  fromAccount: string | null;
  toAccount: string | null;
  amount: string | null;
  description: string | null;
  category: string | null;
  tags: string | null;
  note: string | null;
  currency: string | null;
  createdAt: number;
  updatedAt: number;
}
