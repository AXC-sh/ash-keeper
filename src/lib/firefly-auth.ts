// HDD-TODO #359 — Firefly 401 handling shared by every toast call site.
// Server side sets `X-Firefly-Status` (Firefly's HTTP status, 0 = unreachable,
// absent = not Firefly's failure); never parse the English error text.
// Cross-island signal to SettingsButton, same window-CustomEvent idiom as
// account-override-event.ts.
import type { NotifyOptions } from '../components/notify.js';

export const FIREFLY_TOKEN_EVENT = 'ashkeeper:open-firefly-token';

export interface FireflyTokenEventDetail {
  token: number; // Date.now(), same role as the sibling events' token
}

export function requestFireflyToken() {
  window.dispatchEvent(new CustomEvent<FireflyTokenEventDetail>(FIREFLY_TOKEN_EVENT, {
    detail: { token: Date.now() },
  }));
}

export function isFirefly401(res: { headers: { get(name: string): string | null } }): boolean {
  return res.headers.get('X-Firefly-Status') === '401';
}

/** Toast options: `base` plus an "Open Settings" button when `res` was a Firefly 401. */
export function withFireflyAuthAction(res: { headers: { get(name: string): string | null } }, base: NotifyOptions = {}): NotifyOptions {
  return isFirefly401(res)
    ? { ...base, action: { label: 'Open Settings', onClick: requestFireflyToken } }
    : base;
}
