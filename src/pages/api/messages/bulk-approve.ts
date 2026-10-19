import type { APIRoute } from 'astro';
import { bulkApproveMessages } from '../../../lib/actions.js';

// Item 17 — an optional {ids} body restricts the batch to a client-
// selected subset (Review's row checkboxes). No body / no ids field
// preserves the original select-everything behavior.
export const POST: APIRoute = async ({ request }) => {
  let ids: number[] | undefined;
  try {
    const body = await request.json();
    if (Array.isArray(body?.ids)) {
      ids = body.ids.filter((id: unknown) => typeof id === 'number');
    }
  } catch {
    // No/invalid JSON body — fall back to select-everything.
  }

  const result = await bulkApproveMessages(undefined, ids);
  return new Response(JSON.stringify(result), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      ...(result.fireflyStatus !== undefined ? { 'X-Firefly-Status': String(result.fireflyStatus) } : {}),
    },
  });
};
