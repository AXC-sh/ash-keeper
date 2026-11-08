import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { db } from '../../../../db/index.js';
import { messages } from '../../../../db/schema.js';
import { parseMessageId } from '../../../../lib/api-params.js';

// #247 — read-only; the heavy fields the list routes no longer carry.
// Everything else ApiCallModal shows (bank, type, amounts) is already on the list row.
export const GET: APIRoute = ({ params }) => {
  const id = parseMessageId(params);
  if (id instanceof Response) return id;

  const row = db.select({
    fireflyRequestPayload: messages.fireflyRequestPayload,
    fireflyResponseBody: messages.fireflyResponseBody,
    fireflyResponseStatus: messages.fireflyResponseStatus,
    fireflyPostError: messages.fireflyPostError,
  }).from(messages).where(eq(messages.id, id)).get();
  if (!row) return new Response('Message not found', { status: 404 });

  return new Response(JSON.stringify(row), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
