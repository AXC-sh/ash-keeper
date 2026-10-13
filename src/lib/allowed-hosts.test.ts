import { describe, it, expect } from 'vitest';

// Mirrors the parse-and-filter logic inside allowed-hosts.ts's
// readExtraAllowedHosts() and readEnvAllowedHosts() — the real branching
// logic (the try/catch around the fresh better-sqlite3 connection, and
// process.env itself, both need a real file/process to exercise
// meaningfully) is covered by the live end-to-end check instead: HDD-TODO
// #89's task report notes it was restarted against the real dev DB with
// the column present, absent, and with a populated value; HDD-TODO #125
// removed the hardcoded personal domain in favor of this env var.
function parseEnvAllowedHosts(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw.split(',').map((h) => h.trim().toLowerCase()).filter((h) => h.length > 0);
}
function parseExtraAllowedHosts(raw: string | undefined): string[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((h): h is string => typeof h === 'string' && h.length > 0);
}

describe('readExtraAllowedHosts JSON parsing (HDD-TODO #89)', () => {
  it('returns an empty array for undefined (row/column missing)', () => {
    expect(parseExtraAllowedHosts(undefined)).toEqual([]);
  });

  it('returns an empty array for the default empty-array string', () => {
    expect(parseExtraAllowedHosts('[]')).toEqual([]);
  });

  it('parses a populated array of hostnames', () => {
    expect(parseExtraAllowedHosts('["192.168.1.50","my-other-host.example.com"]'))
      .toEqual(['192.168.1.50', 'my-other-host.example.com']);
  });

  it('falls back to empty on malformed JSON rather than throwing', () => {
    expect(parseExtraAllowedHosts('not json')).toEqual([]);
  });

  it('falls back to empty when the stored value is a JSON object, not an array', () => {
    expect(parseExtraAllowedHosts('{"foo":"bar"}')).toEqual([]);
  });

  it('drops non-string and empty-string entries defensively', () => {
    expect(parseExtraAllowedHosts('["good.host", "", 42, null]')).toEqual(['good.host']);
  });
});

describe('readEnvAllowedHosts parsing (HDD-TODO #125)', () => {
  it('returns an empty array when unset', () => {
    expect(parseEnvAllowedHosts(undefined)).toEqual([]);
  });

  it('returns an empty array for an empty string', () => {
    expect(parseEnvAllowedHosts('')).toEqual([]);
  });

  it('splits, trims, and lowercases a comma-separated list', () => {
    expect(parseEnvAllowedHosts(' Ashkeeper.Example.com , 192.168.1.50 '))
      .toEqual(['ashkeeper.example.com', '192.168.1.50']);
  });

  it('drops empty entries from stray commas', () => {
    expect(parseEnvAllowedHosts('host-a.example.com,,host-b.example.com,'))
      .toEqual(['host-a.example.com', 'host-b.example.com']);
  });
});
