import type { APIRoute } from 'astro';
import { eq, and, asc } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { messages, messageTypes, importBatches } from '../../../db/schema.js';

export const GET: APIRoute = ({ url }) => {
  const batchIdParam = url.searchParams.get('batchId');
  const batchId = batchIdParam ? parseInt(batchIdParam, 10) : NaN;
  if (isNaN(batchId)) {
    return new Response('batchId required', { status: 400 });
  }

  const batch = db.select().from(importBatches).where(eq(importBatches.id, batchId)).get();
  if (!batch) {
    return new Response('Batch not found', { status: 404 });
  }

  const rows = db
    .select({
      id: messages.id,
      bankSlug: messages.bankSlug,
      smsTs: messages.smsTs,
      smsBody: messages.smsBody,
      typeId: messages.typeId,
      typeName: messageTypes.name,
      previewDuplicate: messages.previewDuplicate,
      previewIgnore: messages.previewIgnore,
    })
    .from(messages)
    .leftJoin(messageTypes, eq(messages.typeId, messageTypes.id))
    .where(and(eq(messages.importBatchId, batchId), eq(messages.status, 'staged')))
    .orderBy(asc(messages.smsTs))
    .all();

  return new Response(JSON.stringify({ batch, rows }), {
    headers: { 'Content-Type': 'application/json' },
  });
};
