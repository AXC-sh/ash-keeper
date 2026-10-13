import { describe, it, expect } from 'vitest';

// Mirrors the exact bank-filtering logic in GET /api/tasker/export (item 6):
// `?banks=slug1,slug2` narrows the export; absent entirely, all banks pass
// through unchanged (backward compatible for callers unaware of the param).
function selectBanks(bankRows: { slug: string }[], banksParam: string | null) {
  if (banksParam === null) return bankRows;
  const requestedSlugs = new Set(banksParam.split(',').map((s) => s.trim()).filter(Boolean));
  return bankRows.filter((b) => requestedSlugs.has(b.slug));
}

// Mirrors the exact filename resolution in GET /api/tasker/export (item 5):
// an explicit taskerExportFilename wins; otherwise fall back to a computed
// default derived from the project name. Control characters and quotes are
// stripped/escaped here (at the header sink) because taskerProjectName has
// no input-side validation of its own — it wasn't a header sink before this
// change existed.
function resolveExportFilename(row: { taskerExportFilename: string; taskerProjectName: string }) {
  return (row.taskerExportFilename || `${row.taskerProjectName || 'Ashkeeper'}.prj.xml`)
    .replace(/[\x00-\x1f]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');
}

describe('tasker export bank filtering (item 6)', () => {
  const bankRows = [
    { slug: 'example-bank' },
    { slug: 'other-bank' },
    { slug: 'third-bank' },
  ];

  it('includes all banks when the banks param is absent', () => {
    expect(selectBanks(bankRows, null)).toEqual(bankRows);
  });

  it('filters down to only the requested slugs when present', () => {
    const result = selectBanks(bankRows, 'example-bank,third-bank');
    expect(result.map((b) => b.slug)).toEqual(['example-bank', 'third-bank']);
  });

  it('trims whitespace around comma-separated slugs', () => {
    const result = selectBanks(bankRows, ' example-bank , third-bank ');
    expect(result.map((b) => b.slug)).toEqual(['example-bank', 'third-bank']);
  });

  it('ignores unknown slugs without erroring', () => {
    const result = selectBanks(bankRows, 'example-bank,nonexistent-bank');
    expect(result.map((b) => b.slug)).toEqual(['example-bank']);
  });

  it('produces an empty result when every requested slug is invalid', () => {
    expect(selectBanks(bankRows, 'nonexistent-bank')).toEqual([]);
  });

  it('produces an empty result when the param is explicitly empty', () => {
    expect(selectBanks(bankRows, '')).toEqual([]);
  });
});

describe('tasker export filename resolution (item 5)', () => {
  it('uses the computed default when taskerExportFilename is blank', () => {
    const result = resolveExportFilename({ taskerExportFilename: '', taskerProjectName: 'Ashkeeper' });
    expect(result).toBe('Ashkeeper.prj.xml');
  });

  it('derives the default from a custom project name', () => {
    const result = resolveExportFilename({ taskerExportFilename: '', taskerProjectName: 'MyBankSMS' });
    expect(result).toBe('MyBankSMS.prj.xml');
  });

  it('prefers an explicit taskerExportFilename over the computed default', () => {
    const result = resolveExportFilename({ taskerExportFilename: 'custom-export.xml', taskerProjectName: 'Ashkeeper' });
    expect(result).toBe('custom-export.xml');
  });

  it('escapes double quotes so the value stays a single Content-Disposition token', () => {
    const result = resolveExportFilename({ taskerExportFilename: 'weird"name.xml', taskerProjectName: 'Ashkeeper' });
    expect(result).toBe('weird\\"name.xml');
  });

  it('strips control characters from an unvalidated taskerProjectName-derived default', () => {
    // taskerProjectName has no input-side validation (unlike taskerExportFilename),
    // so a newline or other control char must be stripped at this header sink
    // rather than relied on to have been rejected earlier.
    const result = resolveExportFilename({ taskerExportFilename: '', taskerProjectName: 'My\r\nProject' });
    expect(result).toBe('MyProject.prj.xml');
    expect(result).not.toMatch(/[\x00-\x1f]/);
  });

  it('escapes a pre-existing backslash before escaping a quote, so the two do not combine to close the quoted string early', () => {
    // Escaping order matters: escaping `"` -> `\"` without first escaping a
    // literal `\` lets a value ending in `\"` become `\\"` after naive
    // escaping, which an HTTP quoted-string parser reads as one escaped
    // backslash followed by an UNESCAPED closing quote -- truncating the
    // header value early. The backslash must be escaped first (`\` -> `\\`),
    // then the quote, so every quote in the result stays escaped.
    const result = resolveExportFilename({ taskerExportFilename: '', taskerProjectName: '\\"' });
    expect(countUnescapedQuotes(result)).toBe(0);
  });
});

// Scans a quoted-string-sink value the way an HTTP header parser would:
// a `\` consumes (escapes) the next character, so only a `"` NOT preceded
// by an odd run of backslashes actually terminates the quoted string.
function countUnescapedQuotes(s: string): number {
  let count = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] === '"') count++;
  }
  return count;
}
