import type { Page, Route } from '@playwright/test';

// #269 — made-up Review rows, so specs don't depend on the live queue and nothing
// touches the DB. One owner for the row shape: the keys are exactly what
// GET /api/messages and review.astro send (messageListColumns + type join + attach*).

// Astro island prop serialisation: [0, value] with objects as {k: [0, v]}, arrays as [1, [...]].
export const ser = (v: unknown): string => {
  if (v === null || typeof v !== 'object') return `[0,${JSON.stringify(v)}]`;
  if (Array.isArray(v)) return `[1,[${v.map(ser).join(',')}]]`;
  const o = Object.entries(v as object).map(([k, x]) => `${JSON.stringify(k)}:${ser(x)}`).join(',');
  return `[0,{${o}}]`;
};
// Same characters Astro's escapeHTML escapes in the props attribute.
export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// A card withdrawal from the bank card to the type's static To account.
function row(id: number, day: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  const smsTs = `2001-01-0${day}T10:00:00+03:00`;
  return {
    id, bankSlug: 'placeholder-bank', smsTs, receivedAt: 978332400000 + day, smsBody: `Placeholder purchase ${id}`,
    source: 'webhook', importBatchId: null, dedupKey: `placeholder-${id}`, rawPayload: null, status: 'pending_review',
    previewDuplicate: null, previewIgnore: null, typeId: 900000,
    extractedAmount: '5.000', extractedCurrency: 'JOD', extractedFromAccount: null, extractedCard: '1234',
    extractedDate: `0${day}-Jan-2001`, extractedTime: '10:00', extractedAvailableBalance: null, extractedToAccount: null,
    manualFromAccount: null, manualFromAccountMappingId: null, manualToAccount: null, manualToAccountMappingId: null,
    manualFromAccountId: null, manualToAccountId: null, tokenValues: null, computedBaseAmount: null,
    fireflyTransactionId: null, fireflyPostError: null, fireflyResponseStatus: null, customNote: null,
    category: null, tags: null, splits: null, direction: null, description: null,
    categoryAutoTaggedAt: null, tagsAutoTaggedAt: null, autoApproveRuleId: null, editedAutoApproveKind: 'none',
    createdAt: 978332400000 + day,
    hasFireflyRequest: false,
    typeName: 'Placeholder Card Purchase', typeFromAccount: null, typeToAccount: 'Placeholder Payee',
    typeCardResolvesSide: 'source', typeDirection: 'withdrawal', typeFromAccountMappingId: null,
    typeToAccountMappingId: null, typeFromAccountId: null, typeToAccountId: null,
    resolvedFrom: 'Placeholder Bank', resolvedFromId: null, ingestResolvedFrom: 'Placeholder Bank', aliasedFrom: null,
    resolvedTo: 'Placeholder Payee', resolvedToId: null, ingestResolvedTo: 'Placeholder Payee', aliasedTo: null,
    decidedDirection: 'withdrawal', directionSource: 'template', directionUnknown: false,
    autoTagged: false, autoApproveRule: null, autoTagRule: null,
    ...over,
  };
}

// Newest first, as review.astro orders them. The last row's To is merchant-driven (no static
// To account): its kind label waits for the Firefly account list (#266).
const SHOP = 'PLACEHOLDER SHOP';
export const REVIEW_ROWS = [
  row(900003, 3),
  row(900002, 2),
  row(900001, 1, { typeToAccount: null, extractedToAccount: SHOP, resolvedTo: SHOP, ingestResolvedTo: SHOP }),
];

// The same rows as History shows them after a refetch, so History specs don't read live rows (#271).
export const HISTORY_ROWS = REVIEW_ROWS.map((r) => ({ ...r, status: 'approved', fireflyTransactionId: '1' }));

// The rows ReviewTable's refresh() asks for: /api/messages?status=pending_review | post_failed.
export const reviewRowsFor = (url: string, rows = REVIEW_ROWS) =>
  rows.filter((r) => r.status === new URL(url).searchParams.get('status'));

// The island prop serialised right after initialMessages, per page.
const NEXT_PROP: Record<string, string> = { '/review': 'preferredCurrency', '/history': 'fireflyUrl' };

// #T1. route.fetch on a connection of its own. Playwright's agent keeps idle keep-alive sockets with no
// expiry; the dev server closes them at 6 s idle (Keep-Alive: timeout=5), and a fetch that picks one as it
// closes fails with "route.fetch: read ECONNRESET" (seen under load). Connection: close means none is reused.
export const freshFetch = (route: Route) => route.fetch({ headers: { ...route.request().headers(), connection: 'close' } });

// Serves `path` from the dev server through `edit`. On /review (always) and on /history (when
// `rows` is given) the page's own (live) rows are swapped for `rows` first, so `edit` rewrites
// those, and the row refetch answers with `rows`.
export async function servePage(page: Page, path: string, edit: (html: string) => string = (h) => h, rows?: Record<string, unknown>[]) {
  const list = rows ?? (path === '/review' ? REVIEW_ROWS : undefined);
  if (list) {
    await page.route('**/api/messages?status=*', (route) => route.fulfill({ json: reviewRowsFor(route.request().url(), list) }));
  }
  await page.route(`**${path}`, async (route) => {
    const res = await freshFetch(route);
    let html = await res.text();
    if (list) {
      const before = html;
      const next = NEXT_PROP[path];
      html = html.replace(new RegExp(`&quot;initialMessages&quot;:\\[1,\\[.*?\\]\\],&quot;${next}&quot;`), () =>
        `&quot;initialMessages&quot;:${esc(ser(list))},&quot;${next}&quot;`);
      if (html === before) throw new Error(`servePage: initialMessages prop not found in ${path}`);
    }
    await route.fulfill({ response: res, body: edit(html) });
  });
}
