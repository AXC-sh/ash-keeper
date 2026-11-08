import type { APIRoute } from 'astro';
import { ingest, BankNotFoundError } from '../../lib/pipeline.js';

// New finding #6/#7 — lets a user hand-enter a bank+SMS pair (an SMS Tasker
// missed, for instance) and run it through the real classification
// pipeline exactly like a webhook message. Deliberately a separate route
// from /api/webhook: the webhook sits behind a Service Auth Cloudflare
// Access app (machine credential, no browser involved — CLAUDE.md's
// security posture), while this route is reached from an already-
// authenticated UI session behind the Identity provider Access app.
// Calling /api/webhook directly from the browser would be blocked by
// Access in production; this route reuses ingest() directly instead.
// The resulting message is persisted with source='manual' (flagged in
// Review/Triage/History, but otherwise real data — normal dedup applies,
// and a matched auto_approve type posts to Firefly for real, same as any
// other message).
export const POST: APIRoute = async ({ request }) => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON', { status: 400 });
  }

  if (
    typeof body !== 'object' || body === null ||
    typeof (body as Record<string, unknown>).bank !== 'string' ||
    typeof (body as Record<string, unknown>).sms !== 'string'
  ) {
    return new Response('Missing required fields: bank, sms', { status: 400 });
  }

  const { bank, sms } = body as { bank: string; sms: string };
  // HDD-TODO #52/#62 — no real "received" timestamp exists for a hand-typed
  // message. Pass '' as a sentinel and let ingest()'s isManual branch derive
  // one: it prioritizes a date/time actually parsed out of the sms body
  // (reusing the same classify() pattern-matching used for real SMS) over
  // defaulting to "now", and formats the fallback consistently with a real
  // webhook payload's ts (see pipeline.ts's deriveManualTs for why this
  // matters — a naive `new Date().toISOString()` here previously corrupted
  // the Firefly `date` field on post, see pipeline.ts ingest()).
  const ts = typeof (body as Record<string, unknown>).ts === 'string'
    ? (body as Record<string, unknown>).ts as string
    : '';

  try {
    const result = await ingest({ bank, ts, sms }, undefined, { isManual: true });
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof BankNotFoundError) {
      return new Response(`Unknown bank: ${err.slug}`, { status: 404 });
    }
    console.error('[manual-message] unhandled error', err);
    return new Response('Internal server error', { status: 500 });
  }
};
