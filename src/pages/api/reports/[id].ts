import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { reports } from '../../../db/schema.js';
import { readReportBody, toApi } from '../../../lib/reports.js';

// #273 — one report: read, replace (the whole report), delete. Nothing
// references a report and nothing is written to Firefly.
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const idOf = (params: Record<string, string | undefined>) => {
  const id = Number(params.id);
  return Number.isInteger(id) && id > 0 ? id : null;
};

export const GET: APIRoute = ({ params }) => {
  const id = idOf(params);
  const row = id ? db.select().from(reports).where(eq(reports.id, id)).get() : undefined;
  return row ? json(toApi(row)) : new Response('Not found', { status: 404 });
};

export const PUT: APIRoute = async ({ params, request }) => {
  const id = idOf(params);
  if (!id) return new Response('Invalid id', { status: 400 });
  const fields = await readReportBody(request);
  if (fields instanceof Response) return fields;
  const [row] = db.update(reports).set({ ...fields, updatedAt: Date.now() }).where(eq(reports.id, id)).returning().all();
  return row ? json(toApi(row)) : new Response('Not found', { status: 404 });
};

export const DELETE: APIRoute = ({ params }) => {
  const id = idOf(params);
  if (!id) return new Response('Invalid id', { status: 400 });
  const deleted = db.delete(reports).where(eq(reports.id, id)).returning({ id: reports.id }).all();
  return deleted.length ? new Response(null, { status: 204 }) : new Response('Not found', { status: 404 });
};
