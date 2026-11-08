import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { settings } from '../../db/schema.js';
import { listAccounts, createAccount, FireflyConnectionError, FireflyPostError, fireflyStatusHeader } from '../../lib/firefly.js';
import { clearAccountTypeCache } from '../../lib/dynamic-direction.js';
import { parseNewAccountRequest, fireflyAccountPayload, fireflyKind } from '../../lib/new-account.js';

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

function fireflyConfig() {
  const row = db.select().from(settings).where(eq(settings.id, 1)).get();
  return row && row.fireflyUrl && row.fireflyToken ? { url: row.fireflyUrl, token: row.fireflyToken } : null;
}

// Item 9.5/9.6 — backs the searchable account-select dropdown. Item 9.6
// specifically: account mapping shouldn't be offered at all until Firefly
// credentials are configured and actually reachable, so a 503 here (rather
// than an empty list) is what the client uses to disable the picker.
export const GET: APIRoute = async () => {
  const cfg = fireflyConfig();
  if (!cfg) return json({ error: 'Firefly is not configured' }, 503);

  try {
    return json(await listAccounts(cfg.url, cfg.token));
  } catch (err) {
    const msg = err instanceof FireflyConnectionError ? err.message : String(err);
    return json({ error: msg }, 502, fireflyStatusHeader(err));
  }
};

// #259 — creates the account staged in the Edit popup's From/To picker, on
// Save. An asset or liability already named that (case-insensitive, either
// kind, the requested kind first) is reused instead of creating a duplicate:
// { created: false, account } names the reused account. #262: only an
// expense/revenue of that name lets the create through — no asset/liability twins.
export const POST: APIRoute = async ({ request }) => {
  let body: unknown;
  try { body = await request.json(); } catch { return json({ error: 'Body must be JSON' }, 400); }
  const req = parseNewAccountRequest(body);
  if (typeof req === 'string') return json({ error: req }, 400);

  const cfg = fireflyConfig();
  if (!cfg) return json({ error: 'Firefly is not configured' }, 503);

  try {
    const needle = req.name.toLowerCase();
    const yours = (await listAccounts(cfg.url, cfg.token))
      .filter((a) => ['asset', 'liability'].includes(fireflyKind(a.type)) && a.name.trim().toLowerCase() === needle);
    const existing = yours.find((a) => fireflyKind(a.type) === req.kind) ?? yours[0];
    if (existing) return json({ created: false, account: existing });
    const account = await createAccount(cfg.url, cfg.token, fireflyAccountPayload(req));
    clearAccountTypeCache(); // Dynamic direction sees the new account at once
    return json({ created: true, account }, 201);
  } catch (err) {
    const msg = err instanceof FireflyConnectionError || err instanceof FireflyPostError ? err.message : String(err);
    return json({ error: msg }, 502, fireflyStatusHeader(err));
  }
};
