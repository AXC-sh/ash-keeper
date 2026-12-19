// #278 — a Rule SMS name as a matcher. Own module (no db imports) so the
// Settings → Rules wizard's Covers line runs the server's exact rule.
import { escapeRegex } from './regex-builder.js';

// Q9 (owner): "{branch} counts as a token only if 'branch' is in
// the Tokens list". An SMS name with no known token is exact text (null).
export function compileSmsName(smsName: string, tokens: Map<string, string>): RegExp | null {
  let used = false;
  const source = smsName.trim().split(/(\{[^{}]+\})/).map((part) => {
    const shape = /^\{([^{}]+)\}$/.test(part) ? tokens.get(part.slice(1, -1)) : undefined;
    if (shape === undefined) return escapeRegex(part);
    used = true;
    return `(?:${shape})`;
  }).join('');
  if (!used) return null;
  try {
    return new RegExp(`^${source}$`, 'u');
  } catch {
    // Each shape compiles alone (checked on write); two tokens can still clash
    // (a repeated named group). Such a name matches nothing rather than
    // breaking every resolve.
    return /(?!)/u;
  }
}
