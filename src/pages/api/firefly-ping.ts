import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { settings } from '../../db/schema.js';
import { testConnection, FireflyConnectionError, fireflyStatusHeader } from '../../lib/firefly.js';

// HDD-TODO #27 (backend half) — backs the Firefly banner's heartbeat
// indicator/hover tooltip (UI half is a separate ashkeeper-ui task). Cheap
// by design: no side effects, just times the same lightweight
// testConnection() round-trip already used by Settings' test-before-save
// flow (GET /api/v1/about). Always responds 200 — the ok/error fields carry
// the outcome, not the HTTP status, since the client polls this on an
// interval and a 503 would need the same "is Firefly configured" branching
// duplicated on the client side for no benefit.
export const GET: APIRoute = async () => {
  const row = db.select().from(settings).where(eq(settings.id, 1)).get();
  if (!row || !row.fireflyUrl || !row.fireflyToken) {
    return new Response(JSON.stringify({ ok: false, error: 'Firefly is not configured' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const start = Date.now();
  try {
    await testConnection(row.fireflyUrl, row.fireflyToken);
    return new Response(JSON.stringify({ ok: true, latencyMs: Date.now() - start }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    const msg = err instanceof FireflyConnectionError ? err.message : String(err);
    return new Response(JSON.stringify({ ok: false, latencyMs: Date.now() - start, error: msg }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', ...fireflyStatusHeader(err) },
    });
  }
};
