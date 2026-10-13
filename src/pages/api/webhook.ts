import type { APIRoute } from 'astro';
import { ingest, BankNotFoundError } from '../../lib/pipeline.js';

export const POST: APIRoute = async ({ request }) => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON', { status: 400 });
  }

  // §8.6 — validate required fields
  if (
    typeof body !== 'object' || body === null ||
    typeof (body as Record<string, unknown>).bank !== 'string' ||
    typeof (body as Record<string, unknown>).ts !== 'string' ||
    typeof (body as Record<string, unknown>).sms !== 'string'
  ) {
    return new Response('Missing required fields: bank, ts, sms', { status: 400 });
  }

  const { bank, ts, sms } = body as { bank: string; ts: string; sms: string };
  const sender = typeof (body as Record<string, unknown>).sender === 'string'
    ? (body as Record<string, unknown>).sender as string
    : undefined;

  try {
    const result = await ingest({ bank, ts, sms, sender });
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof BankNotFoundError) {
      return new Response(`Unknown bank: ${err.slug}`, { status: 404 });
    }
    console.error('[webhook] unhandled error', err);
    return new Response('Internal server error', { status: 500 });
  }
};
