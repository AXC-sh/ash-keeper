// HDD-TODO #254 — a host saved in Settings passes the CSRF middleware at once, no restart.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));

let scratchDir: string;
let route: typeof import('./settings.js');
let onRequest: (ctx: any, next: () => Response) => Response;

const post = (origin: string, url = 'http://localhost/api/x') =>
  new Request(url, { method: 'POST', headers: { origin, 'content-type': 'text/plain' }, body: '{}' });

beforeAll(async () => {
  scratchDir = mkdtempSync(join(tmpdir(), 'ashkeeper-hosts-test-'));
  process.env.DATABASE_PATH = join(scratchDir, 'test.sqlite');
  route = await import('./settings.js');
  onRequest = (await import('../../middleware.js')).onRequest as never;
});
afterAll(() => rmSync(scratchDir, { recursive: true, force: true }));

describe('extraAllowedHosts applies live', () => {
  it('refused before save, allowed right after, refused again once removed', async () => {
    const run = (origin: string) => onRequest({ request: post(origin) }, () => new Response('ok')).status;
    const save = (hosts: string[]) => (route.POST as any)({
      request: new Request('http://localhost/api/settings', {
        method: 'POST', body: JSON.stringify({ extraAllowedHosts: hosts }),
      }),
    });
    expect(run('http://192.0.2.7:4321')).toBe(403);
    expect((await save(['192.0.2.7', 'ashkeeper.example.com'])).status).toBe(200);
    expect(run('http://192.0.2.7:4321')).toBe(200);
    expect(run('https://ashkeeper.example.com')).toBe(200);
    await save([]);
    expect(run('http://192.0.2.7:4321')).toBe(403);
    expect(run('http://localhost:4321')).toBe(200);
  });
});
