// HDD-TODO #189 — every "copy" affordance in the app (currently just
// KvpCard.tsx's CopyButton, the only one in the codebase — see that file's
// own comment) funnels through this one function so the fallback/
// failure-reporting logic lives in exactly one place.
//
// Confirmed root cause of the original bug report ("copy icon doesn't
// react"): the old call site's `catch` swallowed ANY failure from
// `navigator.clipboard.writeText(...)` with zero feedback — no error, no
// checkmark, click looks like it did nothing. That much is certain from
// reading the old code; it's not yet confirmed *which* failure the owner
// actually hit.
//
// One plausible (not confirmed) trigger: `navigator.clipboard` only exists
// in a secure context (HTTPS, or localhost) per spec, and this app is
// reachable over plain-HTTP LAN as well as HTTPS via the Cloudflare Tunnel
// — on the HTTP path `navigator.clipboard` is `undefined` and the write
// throws synchronously. But if the owner only ever uses the HTTPS Tunnel
// path, that specific trigger doesn't apply and the real cause is more
// likely a permission-policy/browser-privacy denial instead (still hits
// the same swallowed `catch`). Not distinguished here because both are
// fixed the same way below, but don't cite the HTTP theory as confirmed.
//
// Fixed two ways:
//  1. A legacy `document.execCommand('copy')` fallback (deprecated but
//     still widely supported as of this writing, and — unlike the async
//     Clipboard API — not restricted to secure contexts) so copying can
//     still work when the modern API is unavailable or denied, instead of
//     only reporting that it isn't. Not verified end-to-end in this
//     session (no browser access) — `ashkeeper-qa` should confirm a real
//     copy actually lands on the OS clipboard via this path, not just that
//     the checkmark/error branches fire correctly.
//  2. If both paths fail, the caller finds out (return value), so it can
//     surface a visible error instead of silently no-op'ing.
export async function copyToClipboard(value: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Modern API present but the write itself failed (permission denied,
      // browser quirk) — fall through to the legacy fallback below rather
      // than giving up immediately.
    }
  }

  if (typeof document !== 'undefined' && document.body && typeof document.execCommand === 'function') {
    const textarea = document.createElement('textarea');
    textarea.value = value;
    // Off-screen, non-disruptive — this element exists only for the
    // duration of the copy and is never visible.
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    try {
      textarea.focus();
      textarea.select();
      const ok = document.execCommand('copy');
      if (ok) return true;
    } catch {
      // Fall through to `return false` below.
    } finally {
      document.body.removeChild(textarea);
    }
  }

  return false;
}
