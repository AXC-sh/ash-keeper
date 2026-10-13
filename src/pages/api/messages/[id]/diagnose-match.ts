import type { APIRoute } from 'astro';
import {
  diagnoseMessageMatch,
  MessageNotFoundError,
  MessageTypeNotFoundError,
} from '../../../../lib/actions.js';
import { parseMessageId } from '../../../../lib/api-params.js';

export const POST: APIRoute = async ({ params, request }) => {
  const id = parseMessageId(params);
  if (id instanceof Response) return id;

  let body: { typeId?: unknown };
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid type id', { status: 400 });
  }

  const typeId = body?.typeId;
  if (typeof typeId !== 'number' || !Number.isInteger(typeId) || typeId <= 0) {
    return new Response('Invalid type id', { status: 400 });
  }

  try {
    const result = diagnoseMessageMatch(id, typeId);
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof MessageNotFoundError) return new Response('Message not found', { status: 404 });
    if (err instanceof MessageTypeNotFoundError) return new Response('Message type not found', { status: 404 });
    console.error('[diagnose-match] unhandled error', err);
    return new Response('Internal server error', { status: 500 });
  }
};
