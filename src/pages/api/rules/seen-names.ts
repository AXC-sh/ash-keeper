import type { APIRoute } from 'astro';
import { sql } from 'drizzle-orm';
import { db } from '../../../db/index.js';

// #278 — the From/To names as they came in the SMS (distinct, trimmed, sorted),
// for the Settings → Rules wizard's live "Covers" line on an SMS name.
// shortcut: raw extracted names, not the post-mapping names an SMS name is
// matched against; add those if a card mapping ever hides a covered name.
export const GET: APIRoute = () => {
  const rows = db.all<{ name: string }>(sql`
    SELECT DISTINCT TRIM(name) AS name FROM (
      SELECT extracted_to_account AS name FROM messages
      UNION ALL SELECT extracted_from_account FROM messages
    ) WHERE name IS NOT NULL AND TRIM(name) <> '' ORDER BY name`);
  return new Response(JSON.stringify(rows.map((r) => r.name)), { headers: { 'Content-Type': 'application/json' } });
};
