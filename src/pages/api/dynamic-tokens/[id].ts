import type { APIRoute } from 'astro';
import { eq, ne, and } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { dynamicTokens } from '../../../db/schema.js';

export const GET: APIRoute = ({ params }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });

  const row = db.select().from(dynamicTokens).where(eq(dynamicTokens.id, id)).get();
  if (!row) return new Response('Not found', { status: 404 });

  return new Response(JSON.stringify(row), { headers: { 'Content-Type': 'application/json' } });
};

export const PUT: APIRoute = async ({ params, request }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });

  const existing = db.select().from(dynamicTokens).where(eq(dynamicTokens.id, id)).get();
  if (!existing) return new Response('Not found', { status: 404 });

  let body: { name?: string; shape?: string };
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  const updates: Partial<typeof existing> = {};

  if (body.name != null) {
    const name = body.name.trim();
    if (!name) return new Response('name cannot be empty', { status: 400 });
    const conflict = db.select({ id: dynamicTokens.id })
      .from(dynamicTokens)
      .where(and(eq(dynamicTokens.name, name), ne(dynamicTokens.id, id)))
      .get();
    if (conflict) return new Response('A token with this name already exists', { status: 409 });
    updates.name = name;
  }

  if (body.shape != null) {
    try {
      new RegExp(body.shape, 'u');
    } catch {
      return new Response('shape is not a valid regex fragment', { status: 400 });
    }
    updates.shape = body.shape;
  }

  updates.updatedAt = Date.now();

  // Note: a renamed token's `name` is only ever a marker key embedded (as
  // `token:<old name>`) inside the stored, self-contained regex patterns of
  // any message types that use it — renaming here does NOT rewrite those
  // patterns. Existing types keep matching and keep writing into
  // messages.tokenValues under the *old* name; only this registry's own
  // label/lookup changes. Same non-cascading precedent as DELETE below.
  const [row] = db.update(dynamicTokens).set(updates).where(eq(dynamicTokens.id, id)).returning().all();

  return new Response(JSON.stringify(row), { headers: { 'Content-Type': 'application/json' } });
};

// No FK check needed before delete (unlike card-accounts.ts's DELETE,
// fk-cascade-delete-check skill): dynamic_tokens.id is never referenced by
// a real foreign key anywhere. A type's pattern embeds the token's *name*
// as a literal string marker (`token:<name>`) inside its own already-built,
// self-contained regex + field_map JSON — deleting the registry row here
// only removes the label from this list; any existing type pattern that
// referenced it keeps matching and keeps writing into messages.tokenValues
// under that name exactly as before. Deliberately not rewriting existing
// type patterns on delete (see PUT's rename comment above for the same
// reasoning) — the registry is a convenience label, not the source of
// truth for an already-built pattern.
export const DELETE: APIRoute = ({ params }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });

  const existing = db.select({ id: dynamicTokens.id }).from(dynamicTokens).where(eq(dynamicTokens.id, id)).get();
  if (!existing) return new Response('Not found', { status: 404 });

  db.delete(dynamicTokens).where(eq(dynamicTokens.id, id)).run();
  return new Response(null, { status: 204 });
};
