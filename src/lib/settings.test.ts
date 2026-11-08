import { describe, it, expect } from 'vitest';
import net from 'node:net';

// Mirrors the exact transformation performed by GET /api/settings
function formatSettingsResponse(row: {
  fireflyUrl: string;
  fireflyToken: string;
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
  webhookUrl?: string;
} | undefined) {
  return {
    fireflyUrl: row?.fireflyUrl ?? '',
    tokenConfigured: !!(row?.fireflyToken),
    cfAccessClientId: row?.cfAccessClientId ?? '',
    cfAccessSecretConfigured: !!(row?.cfAccessClientSecret),
    webhookUrl: row?.webhookUrl ?? '',
  };
}

describe('settings response serialization', () => {
  it('never includes the token in the response body', () => {
    const TOKEN = 'eyJhbGciOiJSUzI1NiJ9.secret-token-abc123';
    const row = { fireflyUrl: 'http://firefly.lan', fireflyToken: TOKEN };
    const body = JSON.stringify(formatSettingsResponse(row));
    expect(body).not.toContain(TOKEN);
  });

  it('reports tokenConfigured false when no token is stored', () => {
    const result = formatSettingsResponse({ fireflyUrl: 'http://firefly.lan', fireflyToken: '' });
    expect(result.tokenConfigured).toBe(false);
  });

  it('reports tokenConfigured true when a token is stored', () => {
    const result = formatSettingsResponse({ fireflyUrl: 'http://firefly.lan', fireflyToken: 'tok' });
    expect(result.tokenConfigured).toBe(true);
  });

  it('response object has no fireflyToken key', () => {
    const result = formatSettingsResponse({ fireflyUrl: 'http://f.lan', fireflyToken: 'tok' });
    expect(Object.keys(result)).not.toContain('fireflyToken');
  });

  it('returns empty url and false when row is undefined', () => {
    const result = formatSettingsResponse(undefined);
    expect(result.fireflyUrl).toBe('');
    expect(result.tokenConfigured).toBe(false);
  });

  it('never includes the CF Access secret in the response body', () => {
    const SECRET = 'cf-access-secret-abc123';
    const row = { fireflyUrl: '', fireflyToken: '', cfAccessClientId: 'id123', cfAccessClientSecret: SECRET };
    const body = JSON.stringify(formatSettingsResponse(row));
    expect(body).not.toContain(SECRET);
  });

  it('response object has no cfAccessClientSecret key', () => {
    const result = formatSettingsResponse({ fireflyUrl: '', fireflyToken: '', cfAccessClientSecret: 'secret' });
    expect(Object.keys(result)).not.toContain('cfAccessClientSecret');
  });

  it('reports cfAccessSecretConfigured true only when a secret is stored', () => {
    expect(formatSettingsResponse({ fireflyUrl: '', fireflyToken: '', cfAccessClientSecret: 'x' }).cfAccessSecretConfigured).toBe(true);
    expect(formatSettingsResponse({ fireflyUrl: '', fireflyToken: '' }).cfAccessSecretConfigured).toBe(false);
  });

  it('does return the CF Access client id, since it is not a secret', () => {
    const result = formatSettingsResponse({ fireflyUrl: '', fireflyToken: '', cfAccessClientId: 'my-client-id' });
    expect(result.cfAccessClientId).toBe('my-client-id');
  });
});

// Mirrors the exact fireflyUrl/fireflyToken coupling logic in POST
// /api/settings (HDD-TODO #110): either field can be updated independently,
// falling back to the currently-stored value of the other one to determine
// whether there's enough to test the connection with. Returns the effective
// (url, token) pair to test plus whether the request needs to be rejected
// as incomplete.
function resolveFireflyUpdate(
  body: { fireflyUrl?: string; fireflyToken?: string },
  current: { fireflyUrl?: string; fireflyToken?: string } | undefined,
): { hasFireflyChange: boolean; incomplete: boolean; effectiveUrl?: string; effectiveToken?: string } {
  const hasFireflyChange = body.fireflyUrl !== undefined || body.fireflyToken !== undefined;
  const effectiveUrl = body.fireflyUrl !== undefined ? body.fireflyUrl : current?.fireflyUrl;
  const effectiveToken = body.fireflyToken !== undefined ? body.fireflyToken : current?.fireflyToken;
  return {
    hasFireflyChange,
    incomplete: hasFireflyChange && (!effectiveUrl || !effectiveToken),
    effectiveUrl,
    effectiveToken,
  };
}

describe('fireflyUrl/fireflyToken independent update (HDD-TODO #110)', () => {
  it('allows updating the URL only, reusing the already-stored token', () => {
    const result = resolveFireflyUpdate(
      { fireflyUrl: 'https://new-firefly.lan' },
      { fireflyUrl: 'https://old-firefly.lan', fireflyToken: 'stored-token' },
    );
    expect(result.incomplete).toBe(false);
    expect(result.effectiveUrl).toBe('https://new-firefly.lan');
    expect(result.effectiveToken).toBe('stored-token');
  });

  it('allows updating the token only, reusing the already-stored URL', () => {
    const result = resolveFireflyUpdate(
      { fireflyToken: 'new-token' },
      { fireflyUrl: 'https://old-firefly.lan', fireflyToken: 'stored-token' },
    );
    expect(result.incomplete).toBe(false);
    expect(result.effectiveUrl).toBe('https://old-firefly.lan');
    expect(result.effectiveToken).toBe('new-token');
  });

  it('rejects a URL-only update when no token was ever stored', () => {
    const result = resolveFireflyUpdate({ fireflyUrl: 'https://new-firefly.lan' }, undefined);
    expect(result.incomplete).toBe(true);
  });

  it('rejects a token-only update when no URL was ever stored', () => {
    const result = resolveFireflyUpdate({ fireflyToken: 'new-token' }, undefined);
    expect(result.incomplete).toBe(true);
  });

  it('does not touch Firefly config at all when neither field is submitted', () => {
    const result = resolveFireflyUpdate({}, { fireflyUrl: 'https://old-firefly.lan', fireflyToken: 'stored-token' });
    expect(result.hasFireflyChange).toBe(false);
    expect(result.incomplete).toBe(false);
  });
});

// Mirrors the exact taskerExportFilename validation in POST /api/settings
// (item 5): blank means "use the computed default" so only a non-blank value
// is checked, and path separators are rejected since the value becomes a
// literal Content-Disposition filename, not a path.
function isValidTaskerExportFilename(value: string | undefined): boolean {
  if (value === undefined || value === '') return true;
  return !/[/\\]/.test(value);
}

describe('taskerExportFilename validation (item 5)', () => {
  it('accepts an undefined value (field not being changed)', () => {
    expect(isValidTaskerExportFilename(undefined)).toBe(true);
  });

  it('accepts an empty string (revert to computed default)', () => {
    expect(isValidTaskerExportFilename('')).toBe(true);
  });

  it('accepts a plain filename', () => {
    expect(isValidTaskerExportFilename('my-export.prj.xml')).toBe(true);
  });

  it('rejects a value containing a forward slash', () => {
    expect(isValidTaskerExportFilename('../etc/passwd')).toBe(false);
  });

  it('rejects a value containing a backslash', () => {
    expect(isValidTaskerExportFilename('..\\windows\\system32')).toBe(false);
  });
});

// Mirrors the exact extraAllowedHosts validation in POST /api/settings
// (HDD-TODO #88, bracketed-IPv6 exception added for #111): a bare hostname,
// IPv4 literal, or bracketed IPv6 literal only, matching what
// `new URL(origin).hostname` would ever produce/compare against — no
// protocol, path, port, or whitespace.
const HOSTNAME_RE = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
function isValidExtraHost(h: string): boolean {
  if (h.startsWith('[') && h.endsWith(']')) {
    return net.isIPv6(h.slice(1, -1));
  }
  return h.length > 0 && !/\s/.test(h) && !h.includes('/') && !h.includes(':') && HOSTNAME_RE.test(h);
}

describe('extraAllowedHosts validation (HDD-TODO #88)', () => {
  it('accepts a plain hostname', () => {
    expect(isValidExtraHost('my-other-host.example.com')).toBe(true);
  });

  it('accepts an IPv4 literal', () => {
    expect(isValidExtraHost('192.168.1.50')).toBe(true);
  });

  it('accepts a single-label hostname', () => {
    expect(isValidExtraHost('nas')).toBe(true);
  });

  it('rejects a host:port pair, since .hostname never includes a port', () => {
    expect(isValidExtraHost('192.168.1.50:8080')).toBe(false);
  });

  it('rejects a value with a protocol', () => {
    expect(isValidExtraHost('http://foo.bar')).toBe(false);
  });

  it('rejects a value with a path', () => {
    expect(isValidExtraHost('foo.bar/baz')).toBe(false);
  });

  it('rejects a value containing whitespace', () => {
    expect(isValidExtraHost('foo bar.com')).toBe(false);
  });

  it('rejects an empty string', () => {
    expect(isValidExtraHost('')).toBe(false);
  });

  it('rejects a leading/trailing hyphen label', () => {
    expect(isValidExtraHost('-foo.com')).toBe(false);
    expect(isValidExtraHost('foo-.com')).toBe(false);
  });

  it('dedupes case-insensitively the same way the route lowercases before Set-dedup', () => {
    const normalized = ['MyHost.Example.com', 'myhost.example.com', '192.168.1.50'].map((h) => h.trim().toLowerCase());
    const deduped = [...new Set(normalized)];
    expect(deduped).toEqual(['myhost.example.com', '192.168.1.50']);
  });

  // HDD-TODO #111
  it('accepts a bracketed IPv6 loopback literal', () => {
    expect(isValidExtraHost('[::1]')).toBe(true);
  });

  it('accepts a bracketed full IPv6 literal', () => {
    expect(isValidExtraHost('[2001:db8::1]')).toBe(true);
  });

  it('rejects an unbracketed IPv6 literal (not what new URL().hostname produces)', () => {
    expect(isValidExtraHost('::1')).toBe(false);
  });

  it('rejects a bracketed value that is not a valid IPv6 address', () => {
    expect(isValidExtraHost('[not-an-ip]')).toBe(false);
  });

  it('rejects an empty bracket pair', () => {
    expect(isValidExtraHost('[]')).toBe(false);
  });
});
