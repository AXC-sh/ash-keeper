import type { APIRoute } from 'astro';
import { asc } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { manualTxTemplates } from '../../../db/schema.js';
import { normalizeTemplate, templateNameTaken, type TemplateFields } from '../../../lib/manual-tx.js';

// HDD-TODO #347 — manual transaction templates. Error bodies text/plain,
// success bodies JSON (same convention as auto-tag-rules/).

export const GET: APIRoute = () => {
  const rows = db.select().from(manualTxTemplates).orderBy(asc(manualTxTemplates.name)).all();
  return new Response(JSON.stringify(rows), { headers: { 'Content-Type': 'application/json' } });
};

export const POST: APIRoute = async ({ request }) => {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }
  if (typeof body !== 'object' || body === null) return new Response('Body must be an object', { status: 400 });

  const fields = normalizeTemplate(body);
  if ('error' in fields) return new Response(fields.error, { status: 400 });
  const values = fields as TemplateFields;
  if (templateNameTaken(db, values.name)) {
    return new Response(`A template named "${values.name}" already exists`, { status: 409 });
  }

  const now = Date.now();
  const [row] = db.insert(manualTxTemplates).values({ ...values, createdAt: now, updatedAt: now }).returning().all();
  return new Response(JSON.stringify(row), { status: 201, headers: { 'Content-Type': 'application/json' } });
};
