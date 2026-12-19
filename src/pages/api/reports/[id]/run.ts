import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { db } from '../../../../db/index.js';
import { reports, REPORT_SOURCES, REPORT_GROUPS } from '../../../../db/schema.js';
import { FireflyConnectionError, FireflyPostError, fireflyStatusHeader } from '../../../../lib/firefly.js';
import { runReport, FireflyNotConfigured } from '../../../../lib/reports.js';

// #273 — computes a report now. ?source=firefly|ashkeeper (default: the
// report's), and for a totals report ?start=&end= (YYYY-MM-DD, inclusive)
// and ?groupBy= (default: the report's). Firefly is only read (GET), for both
// sources: the Ashkeeper source refreshes its posted rows from Firefly.
// Firefly failures: 502 + X-Firefly-Status (0 = unreachable), firefly-tags.ts shape.
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
// A real calendar date: the shape, and it survives a round trip (no 30 February).
const isDay = (v: string) => {
  const t = Date.parse(`${v}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
};

export const GET: APIRoute = async ({ params, url }) => {
  const id = Number(params.id);
  const report = Number.isInteger(id) && id > 0 ? db.select().from(reports).where(eq(reports.id, id)).get() : undefined;
  if (!report) return json({ error: 'Not found' }, 404);

  const q = url.searchParams;
  const source = (q.get('source') ?? report.source) as (typeof REPORT_SOURCES)[number];
  if (!REPORT_SOURCES.includes(source)) return json({ error: 'source must be firefly or ashkeeper' }, 400);
  const groupBy = (q.get('groupBy') ?? report.groupBy) as (typeof REPORT_GROUPS)[number];
  if (!REPORT_GROUPS.includes(groupBy)) return json({ error: 'groupBy must be none, category or month' }, 400);
  const start = q.get('start') ?? '';
  const end = q.get('end') ?? '';
  if (report.kind === 'totals' && (!isDay(start) || !isDay(end) || start > end)) {
    return json({ error: 'start and end are required as YYYY-MM-DD, start first' }, 400);
  }

  try {
    return json(await runReport(db, report, { source, start, end, groupBy }));
  } catch (err) {
    if (err instanceof FireflyNotConfigured) return json({ error: err.message }, 503);
    if (err instanceof FireflyConnectionError || err instanceof FireflyPostError) return json({ error: err.message }, 502, fireflyStatusHeader(err));
    throw err;
  }
};
