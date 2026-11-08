import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { settings } from '../../db/schema.js';
import { listTags, FireflyConnectionError, fireflyStatusHeader } from '../../lib/firefly.js';

// HDD-TODO #160 — backs the Tags multi-select in the Edit-extracted-fields
// popup. Same shape as firefly-accounts.ts.
export const GET: APIRoute = async () => {
  const row = db.select().from(settings).where(eq(settings.id, 1)).get();
  if (!row || !row.fireflyUrl || !row.fireflyToken) {
    return new Response(JSON.stringify({ error: 'Firefly is not configured' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const tags = await listTags(row.fireflyUrl, row.fireflyToken);
    return new Response(JSON.stringify(tags), { headers: { 'Content-Type': 'application/json' } });
  } catch (err) {
    const msg = err instanceof FireflyConnectionError ? err.message : String(err);
    return new Response(JSON.stringify({ error: msg }), {
      status: 502,
      headers: { 'Content-Type': 'application/json', ...fireflyStatusHeader(err) },
    });
  }
};
