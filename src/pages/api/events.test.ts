// HDD-TODO #152 — regression test for immediate server-side SSE cleanup on
// client disconnect. No DB dependency (events.ts only touches the in-process
// sseEmitter from src/lib/sse.ts), so unlike card-accounts.test.ts this
// needs no isolated temp-sqlite setup.
import { describe, it, expect } from 'vitest';
import { GET } from './events.js';
import { sseEmitter } from '../../lib/sse.js';

// Give the abort event a task-queue turn to propagate from the
// AbortController to the Request's own signal before asserting.
function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('GET /api/events', () => {
  it('registers a message listener immediately on connect', async () => {
    const before = sseEmitter.listenerCount('message');
    const controller = new AbortController();
    const request = new Request('http://localhost/api/events', { signal: controller.signal });

    const response = await GET({ request } as unknown as Parameters<typeof GET>[0]);
    expect(response.status).toBe(200);
    expect(sseEmitter.listenerCount('message')).toBe(before + 1);

    controller.abort();
    await flush();
    expect(sseEmitter.listenerCount('message')).toBe(before);
  });

  it('cleans up on request.signal abort without waiting for a failed ping write', async () => {
    // Regression guard for HDD-TODO #152: previously cleanup only ran from
    // cancel() (browser closing the stream) or a failed ping write (up to
    // 25s later). This asserts the listener is gone right after abort,
    // not just "eventually".
    const controller = new AbortController();
    const request = new Request('http://localhost/api/events', { signal: controller.signal });
    const before = sseEmitter.listenerCount('message');

    await GET({ request } as unknown as Parameters<typeof GET>[0]);
    expect(sseEmitter.listenerCount('message')).toBe(before + 1);

    controller.abort();
    await flush();

    expect(sseEmitter.listenerCount('message')).toBe(before);
  });

  it('is idempotent if both cancel() and the abort signal fire', async () => {
    const controller = new AbortController();
    const request = new Request('http://localhost/api/events', { signal: controller.signal });
    const before = sseEmitter.listenerCount('message');

    const response = await GET({ request } as unknown as Parameters<typeof GET>[0]);
    const reader = (response.body as ReadableStream).getReader();

    controller.abort();
    await flush();
    // Browser-initiated cancel (e.g. reader released) after the signal already fired.
    await reader.cancel();

    expect(sseEmitter.listenerCount('message')).toBe(before);
  });
});
