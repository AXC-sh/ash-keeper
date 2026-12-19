import type { APIRoute } from 'astro';
import { asc } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { reports } from '../../../db/schema.js';
import { readReportBody, toApi } from '../../../lib/reports.js';

// #273 — reports. Error bodies text/plain, success bodies JSON
// (manual-tx-templates convention).
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const GET: APIRoute = () => json(db.select().from(reports).orderBy(asc(reports.name)).all().map(toApi));

export const POST: APIRoute = async ({ request }) => {
  const fields = await readReportBody(request);
  if (fields instanceof Response) return fields;
  const now = Date.now();
  const [row] = db.insert(reports).values({ ...fields, createdAt: now, updatedAt: now }).returning().all();
  return json(toApi(row), 201);
};
