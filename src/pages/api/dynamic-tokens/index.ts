import type { APIRoute } from 'astro';
import { asc, eq } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { dynamicTokens } from '../../../db/schema.js';
import { tokenPatternConfirm } from '../../../lib/rules.js';

// Dynamic-token Phase B — CRUD for the user-defined named-token registry.
// Mirrors message-types' route-splitting convention (index.ts for
// list/create, [id].ts for get-one/update/delete) rather than
// card-accounts.ts's single-file query-param style, since this is a
// small, individually-editable named entity like a message type, not a
// bulk per-bank mapping list.

export const GET: APIRoute = () => {
  const rows = db.select().from(dynamicTokens).orderBy(asc(dynamicTokens.name)).all();
  return new Response(JSON.stringify(rows), {
    headers: { 'Content-Type': 'application/json' },
  });
};

export const POST: APIRoute = async ({ request }) => {
  let body: { name?: string; shape?: string; confirm?: boolean };
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  const name = body.name?.trim();
  if (!name) {
    return new Response('name is required', { status: 400 });
  }

  const shape = body.shape ?? '\\S+';
  try {
    new RegExp(shape, 'u');
  } catch {
    return new Response('shape is not a valid regex fragment', { status: 400 });
  }

  const existing = db.select({ id: dynamicTokens.id }).from(dynamicTokens).where(eq(dynamicTokens.name, name)).get();
  if (existing) {
    return new Response('A token with this name already exists', { status: 409 });
  }
  const confirm = tokenPatternConfirm(db, name, body.confirm === true);
  if (confirm) return confirm;

  const now = Date.now();
  const [row] = db.insert(dynamicTokens).values({
    name,
    shape,
    createdAt: now,
    updatedAt: now,
  }).returning().all();

  return new Response(JSON.stringify(row), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
};
