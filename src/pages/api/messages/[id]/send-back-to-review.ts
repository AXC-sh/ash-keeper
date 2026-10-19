import type { APIRoute } from 'astro';
import {
  sendPostedMessageToReview,
  MessageNotFoundError,
  MessageNotPostedError,
  FireflyNotConfiguredError,
} from '../../../../lib/actions.js';
import { FireflyPostError, fireflyStatusHeader } from '../../../../lib/firefly.js';
import { parseMessageId } from '../../../../lib/api-params.js';

// HDD-TODO #157's sibling feature — deletes an already-posted transaction
// from Firefly and reverts the local row to 'pending_review' so it re-enters
// the normal Review queue for a fresh approve/edit/reject decision. No
// request body: the confirmation gate (type-to-confirm, money-adjacent) is a
// UI-side concern — same precedent as delete-posted.ts.
export const POST: APIRoute = async ({ params }) => {
  const id = parseMessageId(params);
  if (id instanceof Response) return id;

  try {
    await sendPostedMessageToReview(id);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof MessageNotFoundError) return new Response('Message not found', { status: 404 });
    if (err instanceof MessageNotPostedError) return new Response(err.message, { status: 409 });
    if (err instanceof FireflyNotConfiguredError) return new Response('Firefly is not configured', { status: 503 });
    if (err instanceof FireflyPostError) {
      // Mirrors delete-posted.ts's FireflyPostError handling — 502
      // (upstream failure), not 500, so the client shows the real reason.
      return new Response(err.message, { status: 502, headers: fireflyStatusHeader(err) });
    }
    console.error('[send-back-to-review] unhandled error', err);
    return new Response('Internal server error', { status: 500 });
  }
};
