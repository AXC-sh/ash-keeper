import Database from 'better-sqlite3';
import { resolve } from 'node:path';

// Hostnames the app is actually served from. No real hostname is hardcoded
// here (HDD-TODO #89) — this file ships in the public repo, so a project
// owner's personal domain baked in here would leak to every clone and
// would be wrong for everyone else's deployment anyway. Instead: an
// `ALLOWED_HOSTS` env var (set once, before the process starts — the same
// tier as DATABASE_PATH) merged with whatever's been added via Settings
// (settings.extraAllowedHosts, HDD-TODO #88) at runtime without a
// redeploy. Both are merged in at module load. The CSRF set is also refreshed
// live by refreshAllowedHosts() when Settings saves the list (HDD-TODO #254);
// Vite's dev-server allowedHosts (TUNNEL_HOSTNAMES) is read once at startup
// and only changes after a restart (IPs are never subject to it).
//
// Consumed by two separate checks that both need the merged list:
//  - astro.config.mjs's vite.server.allowedHosts (dev-server DNS-rebinding
//    protection — localhost/127.0.0.1 are allowed by Vite implicitly and
//    don't need to be listed here).
//  - src/middleware.ts's CSRF origin check (compares the request's Origin
//    header hostname against this list; see that file for why it can't
//    just use Astro's built-in security.checkOrigin).
//
// Comma-separated bare hostnames, e.g.
// `ALLOWED_HOSTS=ashkeeper.example.com,192.168.1.50`. Not validated beyond
// trim/lowercase/dropping empties — this is operator-set deployment
// config, not user input crossing a trust boundary (unlike
// settings.extraAllowedHosts, which comes from the Settings UI and IS
// validated in src/pages/api/settings.ts).
function readEnvAllowedHosts(): string[] {
  const raw = process.env.ALLOWED_HOSTS;
  if (!raw) return [];
  const hosts = raw.split(',').map((h) => h.trim().toLowerCase()).filter((h) => h.length > 0);
  // A malformed entry (protocol, port, or path) can never match anything —
  // Set.has() only ever compares against new URL(origin).hostname, which
  // never contains any of those — so it silently fails closed rather than
  // opening a hole. Still worth a startup warning: unlike the validated
  // settings.extraAllowedHosts path, a typo here otherwise leaves a fresh
  // self-hoster stuck at the CSRF wall with no clue why.
  for (const h of hosts) {
    if (h.includes('://') || h.includes('/') || h.includes(':')) {
      console.warn(`[allowed-hosts] ALLOWED_HOSTS entry "${h}" looks malformed (has a protocol, path, or port) `
        + 'and will never match a real request origin — use a bare hostname, e.g. "ashkeeper.example.com".');
    }
  }
  return hosts;
}

// Reads settings.extra_allowed_hosts via a standalone better-sqlite3
// connection rather than importing the shared `db` singleton
// (src/db/index.ts). Deliberate: astro.config.mjs imports this module at
// Vite config-load time, before any application module (and before
// src/db/index.ts's own migrate() call) has ever run in this process —
// importing the singleton here would either run makeDb()'s migration/mkdir
// side effects during Vite's config pass, or instantiate a second copy of
// the module under a different module graph. A fresh, short-lived,
// read-only connection sidesteps both. It's also read before the very
// first migrate() run of a freshly restarted process can have applied a
// brand-new migration (e.g. the one that added this column), so every
// failure mode here (file missing, table missing, column missing) must fall
// back to "no extra hosts", not throw and take the whole config/middleware
// module down with it.
function readExtraAllowedHosts(): string[] {
  const dbPath = resolve(process.env.DATABASE_PATH ?? './data/ashkeeper.sqlite');
  let sqlite: Database.Database | undefined;
  try {
    sqlite = new Database(dbPath, { readonly: true, fileMustExist: true });
    const row = sqlite.prepare('SELECT extra_allowed_hosts FROM settings WHERE id = 1').get() as
      | { extra_allowed_hosts: string }
      | undefined;
    if (!row?.extra_allowed_hosts) return [];
    const parsed = JSON.parse(row.extra_allowed_hosts);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((h): h is string => typeof h === 'string' && h.length > 0);
  } catch {
    // DB file doesn't exist yet, settings row/table/column doesn't exist yet
    // (pre-migration or pre-seed), or the JSON is malformed — all of these
    // just mean "no extra hosts configured (yet)", not a fatal error.
    return [];
  } finally {
    sqlite?.close();
  }
}

export const TUNNEL_HOSTNAMES = [...readEnvAllowedHosts(), ...readExtraAllowedHosts()];

// Hostnames allowed to originate a state-changing request, including
// local dev access that bypasses the tunnel entirely.
export const CSRF_ALLOWED_HOSTNAMES = new Set([...TUNNEL_HOSTNAMES, 'localhost', '127.0.0.1']);

// HDD-TODO #254 — called by POST /api/settings after saving extraAllowedHosts so
// a newly added host passes the CSRF check at once (it used to be refused until
// a restart, including the Restart button's own POST). Mutates the exported Set
// in place so src/middleware.ts's import keeps working; env hosts are kept.
export function refreshAllowedHosts(extraHosts: string[]): void {
  CSRF_ALLOWED_HOSTNAMES.clear();
  for (const h of [...readEnvAllowedHosts(), ...extraHosts, 'localhost', '127.0.0.1']) CSRF_ALLOWED_HOSTNAMES.add(h);
}
