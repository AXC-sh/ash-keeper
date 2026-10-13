import type { APIRoute } from 'astro';
import {
  retriageMessage,
  MessageNotFoundError,
  MessageNotTriageableError,
} from '../../../../lib/actions.js';
import { parseMessageId } from '../../../../lib/api-params.js';

export const POST: APIRoute = async ({ params, request }) => {
  const id = parseMessageId(params);
  if (id instanceof Response) return id;

  let body: { typeId?: number };
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  if (!body.typeId || !Number.isInteger(body.typeId) || body.typeId <= 0) {
    return new Response('typeId is required', { status: 400 });
  }

  try {
    retriageMessage(id, body.typeId);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof MessageNotFoundError) return new Response('Message not found', { status: 404 });
    if (err instanceof MessageNotTriageableError) return new Response(err.message, { status: 409 });
    console.error('[retriage] unhandled error', err);
    return new Response('Internal server error', { status: 500 });
  }
};
