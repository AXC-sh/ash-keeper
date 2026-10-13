import type { APIRoute } from 'astro';
import { spawn } from 'node:child_process';

// HDD-TODO #89 — there is no systemd/pm2/supervisor in front of Ashkeeper
// yet (deployment target is still open, HDD-TODO #71); it currently runs as
// a bare `astro dev --host 0.0.0.0 --json` (or, in production, a bare `node
// .../entry.mjs`) foreground process. So "restart" here means self-respawn:
// reconstruct the exact command that launched *this* process from its own
// argv, spawn a detached copy of it, then exit — not just exit and leave a
// human to notice the server is down and start it back up manually. This is
// the only way a Settings-page click results in a working server again
// without someone at a terminal.
//
// process.argv[0] is the node binary, argv.slice(1) is everything after it
// (e.g. the astro.mjs bin path plus `dev --host 0.0.0.0 --json`, or a future
// production entry.mjs path) — reconstructing from argv generically covers
// both without hardcoding either invocation.
export const POST: APIRoute = () => {
  const [command, ...args] = process.argv;

  const child = spawn(command, args, {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'ignore',
    detached: true,
  });
  // Without this, a spawn failure (binary moved, bad cwd, permissions)
  // emits an unhandled 'error' on the ChildProcess EventEmitter, which
  // throws and crashes this process — the one thing this route exists to
  // recover from. HDD-TODO #168.
  child.on('error', (err) => {
    console.error('[restart] failed to spawn replacement process:', err);
  });
  child.unref();

  // Response must be sent before the parent process exits, or the client
  // never sees it. The delay below runs after spawn() (the child is already
  // launching independently) and gives the response time to flush over the
  // connection before this process goes away — long enough to not race the
  // network write, short enough that the click doesn't feel hung.
  setTimeout(() => process.exit(0), 300);

  return new Response(JSON.stringify({ restarting: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
