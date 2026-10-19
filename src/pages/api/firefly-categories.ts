import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { settings } from '../../db/schema.js';
import { listCategories, FireflyConnectionError, fireflyStatusHeader } from '../../lib/firefly.js';

// HDD-TODO #229 — backs the Category autocomplete in the Edit-extracted-
// fields popup. Same shape as firefly-accounts.ts.
export const GET: APIRoute = async () => {
  const row = db.select().from(settings).where(eq(settings.id, 1)).get();
  if (!row || !row.fireflyUrl || !row.fireflyToken) {
    return new Response(JSON.stringify({ error: 'Firefly is not configured' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const categories = await listCategories(row.fireflyUrl, row.fireflyToken);
    return new Response(JSON.stringify(categories), { headers: { 'Content-Type': 'application/json' } });
  } catch (err) {
    const msg = err instanceof FireflyConnectionError ? err.message : String(err);
    return new Response(JSON.stringify({ error: msg }), {
      status: 502,
      headers: { 'Content-Type': 'application/json', ...fireflyStatusHeader(err) },
    });
  }
};
