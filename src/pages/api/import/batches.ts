import type { APIRoute } from 'astro';
import { desc } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { importBatches } from '../../../db/schema.js';

export const GET: APIRoute = () => {
  const rows = db.select().from(importBatches).orderBy(desc(importBatches.uploadedAt)).all();
  return new Response(JSON.stringify(rows), {
    headers: { 'Content-Type': 'application/json' },
  });
};
