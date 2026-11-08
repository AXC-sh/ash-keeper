import { getTableColumns, sql } from 'drizzle-orm';
import { messages } from '../db/schema.js';

// #247 — the two heavy Firefly columns (~1 MB across History) are only read by
// the "API call" popup, which fetches them from GET /api/messages/[id]/api-call.
// Every list feeding Review/History spreads this instead of getTableColumns(messages).
const { fireflyRequestPayload: _req, fireflyResponseBody: _res, ...lean } = getTableColumns(messages);

export const messageListColumns = {
  ...lean,
  hasFireflyRequest: sql<boolean>`${messages.fireflyRequestPayload} IS NOT NULL`.mapWith(Boolean),
};
