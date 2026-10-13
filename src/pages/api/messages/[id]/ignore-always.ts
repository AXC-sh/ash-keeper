import type { APIRoute } from 'astro';
import {
  ignoreAlways,
  MessageNotFoundError,
  MessageNotTriageableError,
} from '../../../../lib/actions.js';
import { parseMessageId } from '../../../../lib/api-params.js';

export const POST: APIRoute = async ({ params, request }) => {
  const id = parseMessageId(params);
  if (id instanceof Response) return id;

  let body: { pattern?: string; note?: string };
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  if (!body.pattern || typeof body.pattern !== 'string') {
    return new Response('pattern is required', { status: 400 });
  }

  try {
    new RegExp(body.pattern);
  } catch {
    return new Response('pattern is not a valid regex', { status: 400 });
  }

  try {
    ignoreAlways(id, body.pattern, body.note ?? null);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof MessageNotFoundError) return new Response('Message not found', { status: 404 });
    if (err instanceof MessageNotTriageableError) return new Response(err.message, { status: 409 });
    console.error('[ignore-always] unhandled error', err);
    return new Response('Internal server error', { status: 500 });
  }
};
