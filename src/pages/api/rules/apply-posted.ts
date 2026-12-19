import type { APIRoute } from 'astro';
import { applyAutoTagRulesToPosted } from '../../../lib/actions.js';

// HDD-TODO #209 (#278: was /api/auto-tag-rules/apply-posted) — apply auto-tag rules to already-posted History rows and
// re-push them to Firefly. Separate from apply.ts on purpose: that route's
// exclusion of posted rows stays, since it writes locally only.
// Body: { ids: number[] (non-empty, positive integers), dryRun: boolean }.
// Duplicate ids are collapsed; more than MAX_IDS left after that is a 400.
// Results come back one per id, in request order.
const MAX_IDS = 50;

export const POST: APIRoute = async ({ request }) => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }
  if (typeof body !== 'object' || body === null) {
    return new Response('Body must be a JSON object', { status: 400 });
  }
  const { ids, dryRun } = body as Record<string, unknown>;
  if (typeof dryRun !== 'boolean') {
    return new Response('dryRun must be a boolean', { status: 400 });
  }
  if (!Array.isArray(ids) || ids.length === 0
    || !ids.every((v) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0)) {
    return new Response('ids must be a non-empty array of positive integers', { status: 400 });
  }

  const unique = [...new Set(ids as number[])];
  // One Firefly GET+PUT per row must finish inside the tunnel's request
  // timeout; the client chunks larger selections.
  if (unique.length > MAX_IDS) {
    return new Response(`at most ${MAX_IDS} ids per request`, { status: 400 });
  }
  const results = await applyAutoTagRulesToPosted(unique, dryRun);
  // HDD-TODO #229 — first Firefly status among failed rows (401 → token rejected).
  const fireflyStatus = results.find((r) => r.fireflyStatus !== undefined)?.fireflyStatus;
  return new Response(JSON.stringify({ results }), {
    headers: {
      'Content-Type': 'application/json',
      ...(fireflyStatus !== undefined ? { 'X-Firefly-Status': String(fireflyStatus) } : {}),
    },
  });
};
