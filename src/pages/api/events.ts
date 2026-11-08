import type { APIRoute } from 'astro';
import { sseEmitter } from '../../lib/sse.js';

export const GET: APIRoute = ({ request }) => {
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();

      const send = (payload: unknown) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          // Client disconnected; listener will be cleaned up by cancel/abort
        }
      };

      sseEmitter.on('message', send);

      // Keep-alive ping every 25 seconds so proxies don't drop the connection
      const pingInterval = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(': ping\n\n'));
        } catch {
          clearInterval(pingInterval);
        }
      }, 25_000);

      cleanup = () => {
        sseEmitter.off('message', send);
        clearInterval(pingInterval);
      };

      // HDD-TODO #152 — cancel() only fires once the adapter itself notices
      // the stream is dead, which here was only ever discovered by a ping
      // write failing (up to a 25s lag). request.signal fires the instant
      // the underlying connection aborts, so a rapid run of page navigations
      // (each opening its own EventSource, per useSSE.ts) frees its browser
      // connection-pool slot immediately server-side too, instead of leaving
      // up to 25s of overlap where several stacked-up abandoned streams can
      // eat the 6-per-origin HTTP/1.1 budget and stall the next real request.
      request.signal.addEventListener('abort', () => cleanup?.());
    },
    cancel() {
      cleanup?.();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', // Nginx unbuffered streaming
    },
  });
};
