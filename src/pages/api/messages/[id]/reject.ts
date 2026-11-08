import type { APIRoute } from 'astro';
import {
  rejectMessage,
  MessageNotFoundError,
  MessageNotReviewableError,
  MessagePostInProgressError,
} from '../../../../lib/actions.js';
import { parseMessageId } from '../../../../lib/api-params.js';

export const POST: APIRoute = ({ params }) => {
  const id = parseMessageId(params);
  if (id instanceof Response) return id;

  try {
    rejectMessage(id);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof MessageNotFoundError) {
      return new Response('Message not found', { status: 404 });
    }
    if (err instanceof MessageNotReviewableError || err instanceof MessagePostInProgressError) {
      return new Response(err.message, { status: 409 });
    }
    console.error('[reject] unhandled error', err);
    return new Response('Internal server error', { status: 500 });
  }
};
