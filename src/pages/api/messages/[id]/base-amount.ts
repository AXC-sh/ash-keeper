import type { APIRoute } from 'astro';
import {
  setBaseAmount,
  MessageNotFoundError,
  MessageNotReviewableError,
} from '../../../../lib/actions.js';
import { parseMessageId } from '../../../../lib/api-params.js';
import { SplitError } from '../../../../lib/splits.js';

export const POST: APIRoute = async ({ params, request }) => {
  const id = parseMessageId(params);
  if (id instanceof Response) return id;

  let body: { amount?: string };
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  if (!body.amount || isNaN(parseFloat(body.amount))) {
    return new Response('amount is required and must be numeric', { status: 400 });
  }

  try {
    setBaseAmount(id, body.amount);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof MessageNotFoundError) return new Response('Message not found', { status: 404 });
    if (err instanceof MessageNotReviewableError) return new Response(err.message, { status: 409 });
    if (err instanceof SplitError) return new Response(err.message, { status: 400 });
    console.error('[base-amount] unhandled error', err);
    return new Response('Internal server error', { status: 500 });
  }
};
