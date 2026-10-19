import type { APIRoute } from 'astro';
import {
  deletePostedMessage,
  MessageNotFoundError,
  MessageNotPostedError,
  FireflyNotConfiguredError,
} from '../../../../lib/actions.js';
import { FireflyPostError, fireflyStatusHeader } from '../../../../lib/firefly.js';
import { parseMessageId } from '../../../../lib/api-params.js';

// HDD-TODO #157 — deletes an already-posted transaction from Firefly and
// marks the local row 'deleted' (kept, not hard-removed — see delete.ts for
// the unrelated hard-delete used on never-posted rows). No request body:
// the confirmation gate (type-to-confirm, money-adjacent) is a UI-side
// concern, not something this endpoint needs a token for — same precedent
// as deleteBank()/renameBank(), which also don't require a special
// confirmation flag server-side.
export const POST: APIRoute = async ({ params }) => {
  const id = parseMessageId(params);
  if (id instanceof Response) return id;

  try {
    await deletePostedMessage(id);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof MessageNotFoundError) return new Response('Message not found', { status: 404 });
    if (err instanceof MessageNotPostedError) return new Response(err.message, { status: 409 });
    if (err instanceof FireflyNotConfiguredError) return new Response('Firefly is not configured', { status: 503 });
    if (err instanceof FireflyPostError) {
      // Mirrors approve.ts's FireflyPostFailedError handling — 502
      // (upstream failure), not 500, so the client shows the real reason.
      return new Response(err.message, { status: 502, headers: fireflyStatusHeader(err) });
    }
    console.error('[delete-posted] unhandled error', err);
    return new Response('Internal server error', { status: 500 });
  }
};
