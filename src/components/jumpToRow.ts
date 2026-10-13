// Item #10 — module-level pub-sub singleton, same pattern as notify.ts,
// letting IncomingMessageToast (mounted once, globally, in AppLayout) tell
// whichever table island is currently on the page "scroll to and highlight
// this row" without the two islands sharing a component tree. If no table
// on the current page has that row (e.g. the id isn't in the visible
// status/filter set), the subscriber's lookup finds nothing and silently
// no-ops — there is no cross-page navigation here, by design (see
// IncomingMessageToast's onJumpToRow gating, which only offers the button
// when the message's status maps to the current page at all).
type Listener = (id: number) => void;

const listeners = new Set<Listener>();

export function requestJumpToRow(id: number) {
  for (const listener of listeners) listener(id);
}

export function subscribeJumpToRow(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
