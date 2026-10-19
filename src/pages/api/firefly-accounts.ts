import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { settings } from '../../db/schema.js';
import { listAccounts, FireflyConnectionError, fireflyStatusHeader } from '../../lib/firefly.js';

// Item 9.5/9.6 — backs the searchable account-select dropdown. Item 9.6
// specifically: account mapping shouldn't be offered at all until Firefly
// credentials are configured and actually reachable, so a 503 here (rather
// than an empty list) is what the client uses to disable the picker.
export const GET: APIRoute = async () => {
  const row = db.select().from(settings).where(eq(settings.id, 1)).get();
  if (!row || !row.fireflyUrl || !row.fireflyToken) {
    return new Response(JSON.stringify({ error: 'Firefly is not configured' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const accounts = await listAccounts(row.fireflyUrl, row.fireflyToken);
    return new Response(JSON.stringify(accounts), { headers: { 'Content-Type': 'application/json' } });
  } catch (err) {
    const msg = err instanceof FireflyConnectionError ? err.message : String(err);
    return new Response(JSON.stringify({ error: msg }), {
      status: 502,
      headers: { 'Content-Type': 'application/json', ...fireflyStatusHeader(err) },
    });
  }
};
