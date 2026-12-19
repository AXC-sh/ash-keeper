import type { Page } from '@playwright/test';

// #278 — an in-memory stand-in for /api/rules… and /api/dynamic-tokens, so the
// Settings → Rules specs never write to a DB. It mirrors the server's reply
// shapes (data/phase2-api.md in the #278 worktree) and the two behaviours the
// UI must follow: an emptied Rule is deleted (Q7), and a token rename rewrites
// {old} to {new} in SMS names. Both are pinned server-side by vitest
// (rules.test.ts, dynamic-tokens.test.ts); here they only drive the UI.
// Placeholder names only.

export interface StubMatch { id: number; smsName: string }
export interface StubLine { id: number; messageTypeId: number; fromAccount: string | null; category: string | null; tags: string[] }
export interface StubRule {
  id: number; accountName: string; autoApprove?: boolean; autoApproveMaxAmount?: string | null;
  matches?: StubMatch[]; tagLines?: StubLine[];
}
export interface StubToken { id: number; name: string; shape: string }

export const TYPE = { id: 900000, name: 'Placeholder Card Purchase', bankSlug: 'placeholder-bank' };

export function stubRules(page: Page, opts: {
  rules: StubRule[]; tokens?: StubToken[]; myAccounts?: string[]; waitingIds?: number[]; seen?: string[];
  // #280: Firefly's account list didn't load, so the server sends myAccount: null.
  myAccountUnknown?: boolean;
}) {
  const log: string[] = [];
  const sent: { method: string; path: string; body: Record<string, unknown> }[] = [];
  const tokenSent: { method: string; body: Record<string, unknown> }[] = [];
  // Deep copies: a spec's fixtures stay untouched across tests.
  let rules = structuredClone(opts.rules).map((r) => ({ autoApprove: false, autoApproveMaxAmount: null as string | null, matches: [] as StubMatch[], tagLines: [] as StubLine[], ...r }));
  let tokens = structuredClone(opts.tokens ?? []);
  let next = 5000;
  const tokenMap = () => new Map(tokens.map((t) => [t.name, t.shape]));
  const isPattern = (s: string) => [...s.matchAll(/\{([^{}]+)\}/g)].some((m) => tokenMap().has(m[1]));
  const view = (r: (typeof rules)[number]) => ({
    ...r, accountId: null, createdAt: 1, updatedAt: 1,
    matches: r.matches.map((m) => ({ ...m, createdAt: 1, isPattern: isPattern(m.smsName) })),
    tagLines: r.tagLines.map((l) => ({ ...l, typeName: TYPE.name, bankSlug: TYPE.bankSlug, createdAt: 1, updatedAt: 1 })),
    kind: { alias: r.matches.length > 0, tag: r.tagLines.length > 0, approve: r.autoApprove },
    myAccount: opts.myAccountUnknown ? null : (opts.myAccounts ?? []).includes(r.accountName),
  });
  const list = () => [...rules].sort((a, b) => a.accountName.localeCompare(b.accountName)).map(view);
  const pruned = (id: number) => {
    const r = rules.find((x) => x.id === id);
    if (r && !r.matches.length && !r.tagLines.length && !r.autoApprove) { rules = rules.filter((x) => x !== r); return true; }
    return false;
  };
  const withWaiting = (r: (typeof rules)[number]) => {
    const waitingIds = r.autoApprove ? (opts.waitingIds ?? []) : [];
    return { ...view(r), waitingCount: waitingIds.length, waitingIds };
  };

  void page.route('**/api/message-types', (route) => route.fulfill({ json: [TYPE] }));
  void page.route('**/api/rules**', async (route) => {
    const req = route.request();
    const method = req.method();
    const path = new URL(req.url()).pathname;
    log.push(`${method} ${path}`);
    const body = req.postData() ? req.postDataJSON() : {};
    if (method !== 'GET') sent.push({ method, path, body });
    const [, , , id, sub, subId] = path.split('/'); // '', api, rules, id, sub, subId
    const rule = rules.find((r) => r.id === Number(id));
    if (path === '/api/rules' && method === 'GET') return route.fulfill({ json: list() });
    if (path === '/api/rules/seen-names') return route.fulfill({ json: opts.seen ?? [] });
    if (path === '/api/rules/apply') {
      return route.fulfill({ json: { dryRun: !!body.dryRun, scanned: 4, matched: 2, categoriesSet: 2, tagsSet: 1, skippedAlreadySet: 0, changedIds: body.dryRun ? [] : [1, 2], failed: [] } });
    }
    if (path === '/api/rules' && method === 'POST') {
      if (rules.some((r) => r.accountName === body.accountName)) return route.fulfill({ status: 409, body: `A Rule for "${body.accountName}" already exists` });
      const r = {
        id: next++, accountName: body.accountName, autoApprove: !!body.autoApprove, autoApproveMaxAmount: body.autoApproveMaxAmount ?? null,
        matches: (body.matches ?? []).map((smsName: string) => ({ id: next++, smsName })),
        tagLines: (body.tagLines ?? []).map((l: Partial<StubLine>) => ({ id: next++, messageTypeId: 0, fromAccount: null, category: null, tags: [], ...l })),
      };
      if (!r.matches.length && !r.tagLines.length && !r.autoApprove) return route.fulfill({ status: 400, body: 'A Rule needs an SMS name, an auto tag line or auto approve' });
      rules.push(r);
      return route.fulfill({ status: 201, json: withWaiting(r) });
    }
    if (!rule) return route.fulfill({ status: 404, body: 'Not found' });
    if (!sub) {
      if (method === 'DELETE') { rules = rules.filter((r) => r !== rule); return route.fulfill({ status: 204, body: '' }); }
      // #280: matches / tagLines in a PUT are added (the wizard joining this Rule).
      const { matches: addMatches = [], tagLines: addLines = [], ...fields } = body as { matches?: string[]; tagLines?: Partial<StubLine>[] };
      const owner = rules.find((r) => r.matches.some((m) => addMatches.includes(m.smsName)));
      if (owner) return route.fulfill({ status: 409, body: `SMS name belongs to Rule "${owner.accountName}"` });
      rule.matches.push(...addMatches.map((smsName) => ({ id: next++, smsName })));
      rule.tagLines.push(...addLines.map((l) => ({ id: next++, messageTypeId: 0, fromAccount: null, category: null, tags: [], ...l })));
      Object.assign(rule, fields);
      if (pruned(rule.id)) return route.fulfill({ json: { deleted: true } });
      return route.fulfill({ json: withWaiting(rule) });
    }
    if (sub === 'apply-waiting') return route.fulfill({ json: { approved: [11, 12], failed: [], backToReview: [13] } });
    if (sub === 'matches') {
      if (method === 'POST') {
        const owner = rules.find((r) => r.matches.some((m) => m.smsName === body.smsName));
        if (owner) return route.fulfill({ status: 409, body: `SMS name "${body.smsName}" belongs to Rule "${owner.accountName}"` });
        const m = { id: next++, smsName: body.smsName };
        rule.matches.push(m);
        return route.fulfill({ status: 201, json: { ...m, createdAt: 1, isPattern: isPattern(m.smsName) } });
      }
      rule.matches = rule.matches.filter((m) => m.id !== Number(subId));
      return route.fulfill({ json: { ruleDeleted: pruned(rule.id) } });
    }
    // tag-lines
    if (method === 'POST') { const l = { id: next++, fromAccount: null, category: null, tags: [], ...body }; rule.tagLines.push(l); return route.fulfill({ status: 201, json: l }); }
    if (method === 'PUT') { const l = rule.tagLines.find((x) => x.id === Number(subId))!; Object.assign(l, body); return route.fulfill({ json: l }); }
    rule.tagLines = rule.tagLines.filter((l) => l.id !== Number(subId));
    return route.fulfill({ json: { ruleDeleted: pruned(rule.id) } });
  });
  void page.route('**/api/dynamic-tokens**', async (route) => {
    const req = route.request();
    const method = req.method();
    const id = Number(new URL(req.url()).pathname.split('/')[3]);
    log.push(`${method} ${new URL(req.url()).pathname}`);
    if (method === 'GET') return route.fulfill({ json: tokens.map((t) => ({ ...t, createdAt: 1, updatedAt: 1 })) });
    const body = req.postData() ? req.postDataJSON() : {};
    if (method !== 'DELETE') tokenSent.push({ method, body });
    // #280 (server: tokenPatternConfirm): a name SMS names already hold as {name} needs confirm: true.
    const renaming = method === 'POST' || (body.name !== undefined && body.name !== tokens.find((x) => x.id === id)?.name);
    const users = rules.flatMap((r) => r.matches.filter((m) => m.smsName.includes(`{${body.name}}`)).map((m) => ({ smsName: m.smsName, ruleName: r.accountName })));
    if (renaming && users.length && body.confirm !== true) {
      return route.fulfill({ status: 409, json: { error: `Token "${body.name}" would make SMS names match as patterns`, confirmNeeded: true, smsNames: users } });
    }
    if (method === 'POST') { const t = { id: next++, name: body.name, shape: body.shape ?? '\\S+' }; tokens.push(t); return route.fulfill({ status: 201, json: t }); }
    const t = tokens.find((x) => x.id === id)!;
    if (method === 'DELETE') {
      const user = rules.find((r) => r.matches.some((m) => m.smsName.includes(`{${t.name}}`)));
      if (user) return route.fulfill({ status: 409, body: `Token "${t.name}" is used by Rule "${user.accountName}"` });
      tokens = tokens.filter((x) => x !== t);
      return route.fulfill({ status: 204, body: '' });
    }
    // Owner: "Rewrite the SMS names" on rename (server: renameTokenInSmsNames).
    for (const r of rules) for (const m of r.matches) m.smsName = m.smsName.split(`{${t.name}}`).join(`{${body.name}}`);
    Object.assign(t, { name: body.name, shape: body.shape });
    return route.fulfill({ json: { ...t, createdAt: 1, updatedAt: 1 } });
  });
  return { log, sent, tokenSent, rules: () => rules, tokens: () => tokens };
}

export async function openRules(page: Page, path = '/review') {
  await page.goto(path);
  await page.getByTitle('Settings (Ctrl/Cmd+,)').click({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Rules', exact: true }).click();
}
