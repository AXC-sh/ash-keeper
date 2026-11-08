import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { manualTxTemplates } from '../../../db/schema.js';
import { normalizeTemplate, templateNameTaken } from '../../../lib/manual-tx.js';

// HDD-TODO #217 — get/update/delete one template. PUT is partial: only the
// keys present are validated and written. Nothing references a template, so
// DELETE needs no FK check.

function parseId(params: Record<string, string | undefined>): number | Response {
  const id = Number(params.id);
  return Number.isInteger(id) && id > 0 ? id : new Response('Invalid id', { status: 400 });
}

export const GET: APIRoute = ({ params }) => {
  const id = parseId(params);
  if (id instanceof Response) return id;
  const row = db.select().from(manualTxTemplates).where(eq(manualTxTemplates.id, id)).get();
  if (!row) return new Response('Not found', { status: 404 });
  return new Response(JSON.stringify(row), { headers: { 'Content-Type': 'application/json' } });
};

export const PUT: APIRoute = async ({ params, request }) => {
  const id = parseId(params);
  if (id instanceof Response) return id;
  const existing = db.select({ id: manualTxTemplates.id }).from(manualTxTemplates).where(eq(manualTxTemplates.id, id)).get();
  if (!existing) return new Response('Not found', { status: 404 });

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }
  if (typeof body !== 'object' || body === null) return new Response('Body must be an object', { status: 400 });

  const fields = normalizeTemplate(body, true);
  if ('error' in fields) return new Response(fields.error, { status: 400 });
  if (fields.name !== undefined && templateNameTaken(db, fields.name, id)) {
    return new Response(`A template named "${fields.name}" already exists`, { status: 409 });
  }

  const [row] = db.update(manualTxTemplates)
    .set({ ...fields, updatedAt: Date.now() })
    .where(eq(manualTxTemplates.id, id))
    .returning()
    .all();
  return new Response(JSON.stringify(row), { headers: { 'Content-Type': 'application/json' } });
};

export const DELETE: APIRoute = ({ params }) => {
  const id = parseId(params);
  if (id instanceof Response) return id;
  const deleted = db.delete(manualTxTemplates).where(eq(manualTxTemplates.id, id)).returning({ id: manualTxTemplates.id }).all();
  if (deleted.length === 0) return new Response('Not found', { status: 404 });
  return new Response(null, { status: 204 });
};
