import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// HDD-TODO #237 — the Firefly token input is a native <input> with only inline
// styles, so it showed the browser's grey focus ring. FAHEDPIS Focus = opaque
// colorPrimary (ember) ring. It must carry .ak-override-input, whose
// :focus-visible rule is an inset ember ring (safe inside Settings' scroll pane).
// Source-level check: the repo has no Playwright e2e setup; live computed-style
// verification is ashkeeper-qa's.
describe('Firefly token input focus ring', () => {
  const tsx = readFileSync(new URL('./SettingsPopup.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../styles/global.css', import.meta.url), 'utf8');

  it('token input uses the shared ember focus-ring class', () => {
    const m = tsx.match(/<input\s[^>]*?id=\{FIREFLY_TOKEN_FOCUS_TARGET_ID\}[\s\S]*?\/>/);
    expect(m).not.toBeNull();
    expect(m![0]).toContain('className="ak-override-input"');
  });

  it('that class draws an opaque ember inset ring on :focus-visible', () => {
    const rule = css.match(/\.ak-override-input:focus-visible\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule![1]).toMatch(/box-shadow:\s*inset 0 0 0 2px var\(--color-ember\)/);
  });
});
