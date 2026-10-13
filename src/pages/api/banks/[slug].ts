import type { APIRoute } from 'astro';
import { deleteBank, renameBank, BankNotFoundError, BankHasMessagesError } from '../../../lib/actions.js';

// Item HDD-TODO #18 — rename a bank's display name. slug (the primary key)
// is immutable here; see renameBank()'s own comment in actions.ts for why.
export const PATCH: APIRoute = async ({ params, request }) => {
  const slug = params.slug;
  if (!slug) return new Response('Invalid slug', { status: 400 });

  let body: { displayName?: string };
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  const displayName = body.displayName?.trim();
  if (!displayName) return new Response('displayName is required', { status: 400 });

  try {
    const updated = renameBank(slug, displayName);
    return new Response(JSON.stringify(updated), { headers: { 'Content-Type': 'application/json' } });
  } catch (err) {
    if (err instanceof BankNotFoundError) return new Response('Bank not found', { status: 404 });
    console.error('[banks/[slug] PATCH] unhandled error', err);
    return new Response('Internal server error', { status: 500 });
  }
};

// Item 7/15 — bank-delete flow. See deleteBank() in actions.ts for the full
// rationale: messages.bankSlug (and messageTypes/cardAccounts/ignoreRules'
// bankSlug) are NOT NULL with foreign_keys=ON, so unlike message-types/[id].ts
// (which nulls the nullable messages.typeId before deleting), there's no
// column to null out here. A bank with any message history can't be
// deleted (409) rather than cascade-deleting transaction history; a bank
// with no messages yet cascades its messageTypes/cardAccounts/ignoreRules
// and deletes cleanly (204).
export const DELETE: APIRoute = ({ params }) => {
  const slug = params.slug;
  if (!slug) return new Response('Invalid slug', { status: 400 });

  try {
    deleteBank(slug);
    return new Response(null, { status: 204 });
  } catch (err) {
    if (err instanceof BankNotFoundError) return new Response('Bank not found', { status: 404 });
    if (err instanceof BankHasMessagesError) return new Response(err.message, { status: 409 });
    console.error('[banks/[slug] DELETE] unhandled error', err);
    return new Response('Internal server error', { status: 500 });
  }
};
