import { defineMiddleware } from 'astro:middleware';
import { CSRF_ALLOWED_HOSTNAMES } from './lib/allowed-hosts';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const FORM_CONTENT_TYPES = ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'];

function isFormLike(contentType: string | null): boolean {
  if (!contentType) return false;
  const lower = contentType.toLowerCase();
  return FORM_CONTENT_TYPES.some((type) => lower.includes(type));
}

function originHostname(originHeader: string | null): string | null {
  if (!originHeader) return null;
  try {
    return new URL(originHeader).hostname;
  } catch {
    return null;
  }
}

// `new URL(...).hostname` is not "sanitized" for reflection into a response
// body — verified empirically (`new URL('http://evil"foo.com').hostname`
// returns `evil"foo.com` unchanged; quotes/backticks/&/;/{} all survive,
// only NUL/whitespace/`# / : < > ? @ [ \ ] ^ |`/`%` are actually forbidden
// host code points). The Origin header is attacker-controlled (any HTTP
// client can set it, not just same-origin-policy-respecting browsers), so
// before this value gets echoed into the CSRF error text below, strip it
// down to characters that can legitimately appear in a real hostname —
// safe to interpolate into any future context (HTML, log line, etc.)
// regardless of what a same-origin-policy assumption elsewhere might miss.
function safeHostnameForDisplay(hostname: string | null): string | null {
  if (!hostname) return null;
  const stripped = hostname.replace(/[^a-zA-Z0-9.-]/g, '');
  return stripped.length > 0 ? stripped : null;
}

// Reimplements Astro's built-in CSRF origin check (disabled via
// security.checkOrigin: false in astro.config.mjs) against the request's
// Origin *hostname* instead of Astro's reconstructed request URL.
// @astrojs/node's standalone adapter always reconstructs that URL as
// http:// behind the Cloudflare Tunnel's TLS termination (no
// X-Forwarded-Proto support), which made the built-in scheme-sensitive
// comparison always fail for real same-site requests — see the
// astro.config.mjs comment for the full root cause. Comparing hostnames
// only sidesteps that mismatch while still rejecting genuinely
// cross-site requests.
export const onRequest = defineMiddleware((context, next) => {
  const { request } = context;
  if (SAFE_METHODS.has(request.method)) return next();

  const isAllowedOrigin = CSRF_ALLOWED_HOSTNAMES.has(originHostname(request.headers.get('origin')) ?? '');
  const contentType = request.headers.get('content-type');
  const forbidden = contentType ? isFormLike(contentType) && !isAllowedOrigin : !isAllowedOrigin;

  if (forbidden) {
    // Named hostname rather than a bare "forbidden" so a fresh self-hosted
    // clone (HDD-TODO #125) tells the operator exactly what to add to
    // ALLOWED_HOSTS or Settings → Network, instead of a dead end.
    const rejected = safeHostnameForDisplay(originHostname(request.headers.get('origin')));
    const hint = rejected ? ` (origin hostname "${rejected}" is not in ALLOWED_HOSTS or Settings → Network)` : '';
    return new Response(`Cross-site ${request.method} form submissions are forbidden${hint}`, {
      status: 403,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
  return next();
});
