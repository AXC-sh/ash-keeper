import type { APIRoute } from 'astro';
import {
  rematchTriageMessage,
  MessageNotFoundError,
  MessageNotTriageableError,
} from '../../../../lib/actions.js';
import { parseMessageId } from '../../../../lib/api-params.js';

export const POST: APIRoute = async ({ params }) => {
  const id = parseMessageId(params);
  if (id instanceof Response) return id;

  try {
    const result = await rematchTriageMessage(id);
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof MessageNotFoundError) return new Response('Message not found', { status: 404 });
    if (err instanceof MessageNotTriageableError) return new Response(err.message, { status: 409 });
    console.error('[rematch-triage] unhandled error', err);
    return new Response('Internal server error', { status: 500 });
  }
};
