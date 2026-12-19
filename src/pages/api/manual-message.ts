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
  // #277 — `ts` is the dialog's optional Date field. Absent or '' means "not
  // filled": ingest()'s isManual branch derives one (deriveManualTs). Filled,
  // it wins as-is, so it must already be in the smsTs convention
  // (.claude/skills/manual-ts-offset-convention) and a real date.
  const rawTs = (body as Record<string, unknown>).ts;
  const ts = rawTs === undefined ? '' : rawTs;
  if (typeof ts !== 'string' || (ts !== '' && !isValidSmsTs(ts))) {
    return new Response('Invalid ts: expected YYYY-MM-DDTHH:MM:SS+HH:MM', { status: 400 });
  }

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

// Shape check plus a round trip through Date.UTC, which rolls an impossible
// value (Feb 30, 24:00) over to a different one.
function isValidSmsTs(ts: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})[+-](\d{2}):(\d{2})$/.exec(ts);
  if (!m) return false;
  const [y, mo, d, h, mi, s, oh, om] = m.slice(1).map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d
    && t.getUTCHours() === h && t.getUTCMinutes() === mi && t.getUTCSeconds() === s
    && oh <= 14 && om < 60;
}
