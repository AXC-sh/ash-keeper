import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { FIELD_BG, FIELD_BG_HOVER, PLACEHOLDER_COLOR } from './antd-theme';

// FIELD_BG (antd-theme.ts) is the owner; global.css can't import it, so its
// `--ant-color-bg-container` field rule carries a mirrored literal. Fail loudly
// if the two drift apart.
describe('field surface', () => {
  it('global.css field rule mirrors FIELD_BG', () => {
    const css = readFileSync(new URL('../styles/global.css', import.meta.url), 'utf8');
    const m = css.match(/\.ant-input-number-outlined\s*\{\s*--ant-color-bg-container:\s*([^;]+);/);
    expect(m?.[1].trim()).toBe(FIELD_BG);
  });

  it('global.css Select hover rule mirrors FIELD_BG_HOVER', () => {
    const css = readFileSync(new URL('../styles/global.css', import.meta.url), 'utf8');
    const m = css.match(/\.ant-select-outlined:not\(\.ant-select-disabled\):not\(\.ant-select-open\):hover\s*\{\s*background-color:\s*([^;]+);/);
    expect(m?.[1].trim()).toBe(FIELD_BG_HOVER);
  });

  it('PLACEHOLDER_COLOR equals --color-placeholder (72% muted over FIELD_BG)', () => {
    const css = readFileSync(new URL('../styles/global.css', import.meta.url), 'utf8');
    expect(css).toMatch(/--color-placeholder:\s*color-mix\(in srgb, var\(--color-muted\) 72%, #0a0908\)/);
    const mix = (a: number, b: number) => Math.round(a * 0.72 + b * 0.28);
    const muted = [0x8a, 0x81, 0x77], bg = [0x0a, 0x09, 0x08];
    const hex = '#' + muted.map((m, i) => mix(m, bg[i]).toString(16).padStart(2, '0')).join('');
    expect(PLACEHOLDER_COLOR).toBe(hex);
    expect(FIELD_BG).toBe('#0a0908');
  });
});
