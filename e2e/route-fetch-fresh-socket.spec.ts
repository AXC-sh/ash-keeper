import { expect, test } from '@playwright/test';
import http from 'node:http';
import { servePage } from './review-rows';

// #T1. Playwright's route.fetch agent keeps idle keep-alive sockets with no expiry; the dev server closes
// them at 6 s idle (Keep-Alive: timeout=5). A fetch that picks one as it closes fails with
// "route.fetch: read ECONNRESET" (dynamic-direction.spec.ts:101 under load). So no passthrough may reuse one.
test('servePage: every passthrough fetch opens its own connection', async ({ page }, info) => {
  test.skip(info.project.name !== 'laptop', 'transport check, same on every viewport');
  const sent: string[] = [];
  const reused: string[] = [];
  // shortcut: patches Node's undocumented Agent.addRequest in this worker; replace if Node drops it.
  const proto = http.Agent.prototype as unknown as { addRequest: (req: unknown, opts: http.RequestOptions) => void };
  const add = proto.addRequest;
  proto.addRequest = function (this: http.Agent, req, opts) {
    sent.push(String(opts.path));
    if (this.freeSockets[this.getName(opts)]?.length) reused.push(String(opts.path));
    return add.call(this, req, opts);
  };
  try {
    await servePage(page, '/review');
    await page.goto('/review');
    await page.goto('/review');
  } finally {
    proto.addRequest = add;
  }
  expect(sent, 'both page loads went through route.fetch').toEqual(['/review', '/review']);
  expect(reused, 'requests sent on a reused keep-alive socket').toEqual([]);
});
