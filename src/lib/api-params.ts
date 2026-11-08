// HDD-TODO #112 — the `Number(params.id)` + integer/positive validation was
// hand-copied identically across 15 of src/pages/api/messages/[id]/*.ts
// route files. One shared helper here, one place to fix if the validation
// ever needs to change (e.g. a future non-numeric id scheme).
//
// Returns the parsed id on success, or a ready-to-return 400 Response on
// failure — callers do:
//
//   const id = parseMessageId(params);
//   if (id instanceof Response) return id;
//
// rather than a throw, since Astro route handlers return Response, not
// throw it, and this keeps every call site's control flow a plain early
// return (sync-callable, no try/catch needed just for id parsing).
export function parseMessageId(params: Record<string, string | undefined>): number | Response {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return new Response('Invalid message id', { status: 400 });
  }
  return id;
}
