import type { APIRoute } from 'astro';
import { createManualTransaction, normalizeManualTx, ManualTxError } from '../../lib/manual-tx.js';

// HDD-TODO #347 — create a manual transaction (no SMS, no classification).
// Distinct from /api/manual-message, which hand-enters an SMS and runs the
// parser. 201 whenever the row was created — including when the requested
// Firefly post failed (status 'post_failed' + error), since the row is
// durably stored and retryable from Review like any SMS row.
export const POST: APIRoute = async ({ request }) => {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }
  if (typeof body !== 'object' || body === null) return new Response('Body must be an object', { status: 400 });

  const input = normalizeManualTx(body);
  if ('error' in input) return new Response(input.error, { status: 400 });

  try {
    const result = await createManualTransaction(input);
    return new Response(JSON.stringify(result), {
      status: 201,
      headers: {
        'Content-Type': 'application/json',
        ...(result.fireflyStatus !== null ? { 'X-Firefly-Status': String(result.fireflyStatus) } : {}),
      },
    });
  } catch (err) {
    if (err instanceof ManualTxError) return new Response(err.message, { status: err.status });
    console.error('[manual-transactions] unhandled error', err);
    return new Response('Internal server error', { status: 500 });
  }
};
