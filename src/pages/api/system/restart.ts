import type { APIRoute } from 'astro';
import { spawn } from 'node:child_process';

// HDD-TODO #88 / #254 — two modes.
// Supervised (ASHKEEPER_SUPERVISED set: systemd, OpenRC supervise-daemon,
// Docker restart policy): just exit 0 after the response flushes and let the
// supervisor bring the process back. Spawning a copy here would fight it for
// the port.
// Unsupervised (bare `pnpm dev` / `node entry.mjs`): self-respawn — rebuild the
// launch command from process.argv (argv[0] is node, the rest is the bin path
// plus args), spawn a detached copy, then exit.
// Identifies this process; the client polls GET until it changes (#255). The
// old process can still answer ~300 ms after the POST, so "got a 200" is not enough.
const BOOT = `${process.pid}-${Date.now()}`;
const json = (body: object) => new Response(JSON.stringify(body), {
  status: 200,
  headers: { 'Content-Type': 'application/json' },
});

export const GET: APIRoute = () => json({ boot: BOOT });

export const POST: APIRoute = () => {
  if (process.env.ASHKEEPER_SUPERVISED) {
    setTimeout(() => process.exit(0), 300);
    return json({ restarting: true, boot: BOOT });
  }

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
  // recover from. HDD-TODO #108.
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

  return json({ restarting: true, boot: BOOT });
};
