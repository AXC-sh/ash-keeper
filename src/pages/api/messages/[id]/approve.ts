import type { APIRoute } from 'astro';
import {
  approveMessage,
  MessageNotFoundError,
  MessageNotReviewableError,
  MessagePostInProgressError,
  FireflyNotConfiguredError,
  FireflyPostFailedError,
  MissingBaseAmountError,
  DirectionUndecidableError,
} from '../../../../lib/actions.js';
import { parseMessageId } from '../../../../lib/api-params.js';

export const POST: APIRoute = async ({ params }) => {
  const id = parseMessageId(params);
  if (id instanceof Response) return id;

  try {
    await approveMessage(id);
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
    if (err instanceof FireflyNotConfiguredError) {
      return new Response('Firefly is not configured', { status: 503 });
    }
    if (err instanceof MissingBaseAmountError) {
      // HDD-TODO #107 — was falling through to the generic 500 below,
      // hiding a real, user-actionable condition (needs a manual base
      // amount per §7.7) behind "Internal server error".
      return new Response(err.message, { status: 409 });
    }
    if (err instanceof DirectionUndecidableError) {
      return new Response(err.message, { status: 409 });
    }
    if (err instanceof FireflyPostFailedError) {
      // The row is already recorded as post_failed with this same message —
      // 502 (upstream failure) rather than 500, so the client shows the
      // real reason instead of a generic "internal server error".
      return new Response(err.message, {
        status: 502,
        headers: err.fireflyStatus === null ? {} : { 'X-Firefly-Status': String(err.fireflyStatus) },
      });
    }
    console.error('[approve] unhandled error', err);
    return new Response('Internal server error', { status: 500 });
  }
};
