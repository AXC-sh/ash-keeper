import type { APIRoute } from 'astro';
import { processBulkImport } from '../../../lib/bulk-import.js';

export const POST: APIRoute = async ({ request }) => {
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return new Response('Expected multipart/form-data', { status: 400 });
  }

  const file = formData.get('file');
  if (!file || !(file instanceof File)) {
    return new Response('No file provided', { status: 400 });
  }
  if (!file.name.toLowerCase().endsWith('.zip')) {
    return new Response('File must be a .zip archive', { status: 400 });
  }

  const buffer = Buffer.from(await file.arrayBuffer());

  try {
    const result = processBulkImport(buffer, file.name);
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 422,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
