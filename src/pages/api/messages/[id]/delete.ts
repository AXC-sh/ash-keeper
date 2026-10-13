import type { APIRoute } from 'astro';
import {
  deleteMessage,
  MessageNotFoundError,
} from '../../../../lib/actions.js';
import { parseMessageId } from '../../../../lib/api-params.js';

export const POST: APIRoute = ({ params }) => {
  const id = parseMessageId(params);
  if (id instanceof Response) return id;

  try {
    deleteMessage(id);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof MessageNotFoundError) {
      return new Response('Message not found', { status: 404 });
    }
    console.error('[delete] unhandled error', err);
    return new Response('Internal server error', { status: 500 });
  }
};
