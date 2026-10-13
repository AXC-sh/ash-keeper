import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// vitest and astro check never parse global.css, so a stray `}` shipped once
// (500 on every page, "CssSyntaxError: Missing opening {"). postcss is not a
// direct dependency, so this is a comment-aware brace-balance check instead:
// it catches that class of mistake without adding one.
describe('global.css', () => {
  it('has balanced braces and never closes more than it opened', () => {
    const css = readFileSync(new URL('./global.css', import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
    let depth = 0;
    const lines = css.split('\n');
    for (let i = 0; i < lines.length; i++) {
      for (const ch of lines[i]) {
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          expect(depth, `unmatched "}" near stripped line ${i + 1}: ${lines[i].trim()}`).toBeGreaterThanOrEqual(0);
        }
      }
    }
    expect(depth).toBe(0);
  });
});
