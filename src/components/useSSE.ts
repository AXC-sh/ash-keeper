import { useEffect, useRef } from 'preact/hooks';

export interface SSEEvent {
  type: string;
  id?: number;
  status?: string;
}

type Listener = (e: SSEEvent) => void;

// Every table/badge/toast on a page calls useSSE() independently (up to 8
// call sites at once) — each opening its own EventSource hit the browser's
// 6-connections-per-host cap with just two tabs, hanging every further
// request on the host. One shared connection per tab, ref-counted by the
// listener set, fixes that regardless of how many consumers mount.
let sharedSource: EventSource | null = null;
const listeners = new Set<Listener>();

// HDD-TODO #212 — Astro is MPA, not SPA: every tab switch is a full page
// navigation that tears down this module's JS realm entirely, so the
// per-page sharing above never covers cross-navigation cleanup. The browser
// aborting an in-flight EventSource on navigate is usually near-instant, but
// isn't guaranteed synchronous with the moment the click happens — under
// rapid repeated navigation, closing explicitly the instant a navigation
// starts (rather than waiting on the browser's own teardown) narrows the
// window where an old connection and a new one briefly overlap, competing
// for the same 6-per-origin HTTP/1.1 budget this file's own top comment
// already documents. Registered once at module load, not per-hook-call.
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    sharedSource?.close();
    sharedSource = null;
  });
}

function ensureSharedSource(): EventSource {
  if (!sharedSource) {
    const es = new EventSource('/api/events');
    es.onmessage = (ev) => {
      let parsed: SSEEvent;
      try {
        parsed = JSON.parse(ev.data) as SSEEvent;
      } catch {
        return; // malformed event — ignore
      }
      for (const listener of listeners) listener(parsed);
    };
    sharedSource = es;
  }
  return sharedSource;
}

export function useSSE(onEvent: (e: SSEEvent) => void) {
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    const listener: Listener = (e) => onEventRef.current(e);
    return subscribeSSE(listener);
  }, []);
}

// Plain (non-hook) subscribe for callers that aren't Preact components — e.g.
// canvas-animation.ts, a vanilla module script with no component lifecycle to
// hang a useEffect off. Shares the same singleton connection/listener-count
// bookkeeping as useSSE() above, so a vanilla-script subscriber doesn't add a
// second EventSource on top of the one every island already shares (see this
// file's top-of-file comment on the 6-connections-per-host cap).
export function subscribeSSE(listener: Listener): () => void {
  listeners.add(listener);
  ensureSharedSource();

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && sharedSource) {
      sharedSource.close();
      sharedSource = null;
    }
  };
}
