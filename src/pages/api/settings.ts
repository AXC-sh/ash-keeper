import type { APIRoute } from 'astro';
import net from 'node:net';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { settings } from '../../db/schema.js';
import { testConnection, normalizeFireflyUrl, FireflyConnectionError, fireflyStatusHeader } from '../../lib/firefly.js';
import { retryFailedPosts } from '../../lib/actions.js';
import { refreshAllowedHosts } from '../../lib/allowed-hosts.js';

// HDD-TODO #88 — a bare hostname (or IPv4 literal), matching what
// `new URL(origin).hostname` (see middleware.ts's originHostname()) actually
// produces/compares against. `.hostname` never includes a port, so a
// `host:port` entry could never match anything the CSRF check or Vite's
// allowedHosts check ever compare it to — rejected outright rather than
// silently accepted and silently useless. No protocol, path, or whitespace.
const HOSTNAME_RE = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

// HDD-TODO #111 — the WHATWG URL parser always keeps the brackets on an
// IPv6 hostname (`new URL('http://[::1]:3000/').hostname === '[::1]'`), so a
// bracketed IPv6 literal is exactly what `new URL(origin).hostname` produces
// and must be accepted here too. It's a real exception to "no colons": the
// bracket form is unambiguous (the brackets are what let `.host` separate
// the address from a trailing `:port`), so it's checked before, not instead
// of, the colon-rejection below. Validated via Node's own `net.isIPv6`
// rather than a hand-rolled regex — full RFC 5952 IPv6 shape validation is
// not something worth re-deriving by hand.
function isValidExtraHost(h: string): boolean {
  if (h.startsWith('[') && h.endsWith(']')) {
    return net.isIPv6(h.slice(1, -1));
  }
  return h.length > 0 && !/\s/.test(h) && !h.includes('/') && !h.includes(':') && HOSTNAME_RE.test(h);
}

export const GET: APIRoute = () => {
  const row = db.select().from(settings).where(eq(settings.id, 1)).get();
  // Never return the Firefly token or CF Access secret — only confirm configured state
  return new Response(JSON.stringify({
    fireflyUrl: row?.fireflyUrl ?? '',
    tokenConfigured: !!(row?.fireflyToken),
    cfAccessClientId: row?.cfAccessClientId ?? '',
    cfAccessSecretConfigured: !!(row?.cfAccessClientSecret),
    webhookUrl: row?.webhookUrl ?? '',
    retryTriggerBssid: row?.retryTriggerBssid ?? '',
    preferredCurrency: row?.preferredCurrency ?? 'JOD',
    taskerProjectName: row?.taskerProjectName ?? 'Ashkeeper',
    taskerScreenDmetric: row?.taskerScreenDmetric ?? '',
    taskerExportFilename: row?.taskerExportFilename ?? '',
    extraAllowedHosts: JSON.parse(row?.extraAllowedHosts ?? '[]'),
  }), { headers: { 'Content-Type': 'application/json' } });
};

export const POST: APIRoute = async ({ request }) => {
  let body: {
    fireflyUrl?: string;
    fireflyToken?: string;
    cfAccessClientId?: string;
    cfAccessClientSecret?: string;
    webhookUrl?: string;
    retryTriggerBssid?: string;
    preferredCurrency?: string;
    taskerProjectName?: string;
    taskerScreenDmetric?: string;
    taskerExportFilename?: string;
    extraAllowedHosts?: string[];
  };
  try { body = await request.json(); }
  catch { return new Response('Invalid JSON', { status: 400 }); }

  if (body.preferredCurrency !== undefined && !/^[A-Za-z]{3}$/.test(body.preferredCurrency)) {
    return new Response('preferredCurrency must be a 3-letter currency code', { status: 400 });
  }

  if (body.taskerScreenDmetric !== undefined && body.taskerScreenDmetric !== ''
    && !/^\d+(\.\d+)?,\d+(\.\d+)?$/.test(body.taskerScreenDmetric)) {
    return new Response('taskerScreenDmetric must be "WIDTH,HEIGHT" in pixels (e.g. "1080.0,2273.0"), or blank to omit it', { status: 400 });
  }

  // Item 5 — basic filename sanity: blank means "use the computed default"
  // (see export.ts), so only a non-blank value is validated. Path separators
  // are rejected since this becomes a literal Content-Disposition filename,
  // not a path.
  if (body.taskerExportFilename !== undefined && body.taskerExportFilename !== ''
    && /[/\\]/.test(body.taskerExportFilename)) {
    return new Response('taskerExportFilename must not contain / or \\ characters', { status: 400 });
  }

  let dedupedExtraHosts: string[] | undefined;
  if (body.extraAllowedHosts !== undefined) {
    if (!Array.isArray(body.extraAllowedHosts) || !body.extraAllowedHosts.every((h) => typeof h === 'string')) {
      return new Response('extraAllowedHosts must be an array of strings', { status: 400 });
    }
    const normalized = body.extraAllowedHosts.map((h) => h.trim().toLowerCase());
    const invalid = normalized.find((h) => !isValidExtraHost(h));
    if (invalid !== undefined) {
      return new Response(
        `extraAllowedHosts: "${invalid}" is not a bare hostname (no protocol, path, port, or whitespace)`,
        { status: 400 },
      );
    }
    dedupedExtraHosts = [...new Set(normalized)];
  }

  // HDD-TODO #110 — fireflyUrl and fireflyToken no longer need to be
  // submitted together: either can be updated independently, falling back
  // to the currently-stored value of the other to actually test the
  // connection against. testConnection always needs a real (url, token)
  // pair, so if the request touches either field but the *other* one is
  // still empty (nothing submitted this request, nothing stored previously
  // — e.g. first-time setup submitting only the URL), that's a real
  // incomplete-config error, not the old all-or-nothing coupling.
  const current = db.select().from(settings).where(eq(settings.id, 1)).get();
  const hasFireflyChange = body.fireflyUrl !== undefined || body.fireflyToken !== undefined;
  const effectiveUrlRaw = body.fireflyUrl !== undefined ? body.fireflyUrl : current?.fireflyUrl;
  const effectiveToken = body.fireflyToken !== undefined ? body.fireflyToken : current?.fireflyToken;

  if (hasFireflyChange && (!effectiveUrlRaw || !effectiveToken)) {
    return new Response(
      'fireflyUrl and fireflyToken must both be set to test the connection — submit the missing one, or configure it first',
      { status: 400 },
    );
  }

  const url = hasFireflyChange ? normalizeFireflyUrl(effectiveUrlRaw!) : undefined;

  if (hasFireflyChange) {
    try {
      await testConnection(url!, effectiveToken!);
    } catch (err) {
      const msg = err instanceof FireflyConnectionError ? err.message : String(err);
      return new Response(JSON.stringify({ error: msg }), {
        status: 422,
        headers: { 'Content-Type': 'application/json', ...fireflyStatusHeader(err) },
      });
    }
  }

  const merged = {
    id: 1 as const,
    fireflyUrl: hasFireflyChange ? url! : (current?.fireflyUrl ?? ''),
    fireflyToken: hasFireflyChange ? effectiveToken! : (current?.fireflyToken ?? ''),
    cfAccessClientId: body.cfAccessClientId !== undefined ? body.cfAccessClientId : (current?.cfAccessClientId ?? ''),
    cfAccessClientSecret: body.cfAccessClientSecret !== undefined ? body.cfAccessClientSecret : (current?.cfAccessClientSecret ?? ''),
    webhookUrl: body.webhookUrl !== undefined ? body.webhookUrl : (current?.webhookUrl ?? ''),
    retryTriggerBssid: body.retryTriggerBssid !== undefined ? body.retryTriggerBssid : (current?.retryTriggerBssid ?? ''),
    preferredCurrency: body.preferredCurrency !== undefined ? body.preferredCurrency.toUpperCase() : (current?.preferredCurrency ?? 'JOD'),
    taskerProjectName: body.taskerProjectName !== undefined ? (body.taskerProjectName || 'Ashkeeper') : (current?.taskerProjectName ?? 'Ashkeeper'),
    taskerScreenDmetric: body.taskerScreenDmetric !== undefined ? body.taskerScreenDmetric : (current?.taskerScreenDmetric ?? ''),
    taskerExportFilename: body.taskerExportFilename !== undefined ? body.taskerExportFilename : (current?.taskerExportFilename ?? ''),
    extraAllowedHosts: dedupedExtraHosts !== undefined ? JSON.stringify(dedupedExtraHosts) : (current?.extraAllowedHosts ?? '[]'),
    updatedAt: Date.now(),
  };

  db.insert(settings)
    .values(merged)
    .onConflictDoUpdate({ target: settings.id, set: merged })
    .run();

  if (dedupedExtraHosts !== undefined) refreshAllowedHosts(dedupedExtraHosts);

  // Item 2 — a credential fix is exactly the moment stuck post_failed rows
  // are most likely to now succeed; only runs when the URL/token actually
  // changed and passed testConnection above, so this never fires against
  // an unreachable Firefly.
  const retryResult = hasFireflyChange ? await retryFailedPosts({ db }) : null;

  return new Response(JSON.stringify({
    fireflyUrl: merged.fireflyUrl,
    tokenConfigured: !!merged.fireflyToken,
    cfAccessClientId: merged.cfAccessClientId,
    cfAccessSecretConfigured: !!merged.cfAccessClientSecret,
    webhookUrl: merged.webhookUrl,
    retryTriggerBssid: merged.retryTriggerBssid,
    preferredCurrency: merged.preferredCurrency,
    taskerProjectName: merged.taskerProjectName,
    taskerScreenDmetric: merged.taskerScreenDmetric,
    taskerExportFilename: merged.taskerExportFilename,
    extraAllowedHosts: JSON.parse(merged.extraAllowedHosts),
    ...(retryResult ? { retried: retryResult.retried, stillFailed: retryResult.stillFailed } : {}),
  }), { headers: { 'Content-Type': 'application/json' } });
};
