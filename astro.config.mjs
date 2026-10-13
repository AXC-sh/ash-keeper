// @ts-check
import { defineConfig } from 'astro/config';
import node from '@astrojs/node';
import preact from '@astrojs/preact';
import tailwind from '@tailwindcss/vite';
import { TUNNEL_HOSTNAMES } from './src/lib/allowed-hosts.ts';

export default defineConfig({
  output: 'server',
  adapter: node({ mode: 'standalone' }),
  // Astro's built-in CSRF origin check (security.checkOrigin, default true)
  // compares the browser's Origin header against the request URL Astro
  // reconstructs server-side. @astrojs/node's standalone adapter builds
  // that URL's protocol from req.socket.encrypted alone — it has no
  // trustProxy/X-Forwarded-Proto support — so behind the Cloudflare Tunnel
  // (which terminates TLS and forwards plain HTTP) it always reconstructs
  // http://, while the browser sends Origin: https://. Every non-GET
  // request (e.g. Approve) then 403s with "Cross-site POST form
  // submissions are forbidden", even same-origin. This check also runs
  // before any user middleware, so it can't be patched from
  // src/middleware.ts — it has to be disabled here. src/middleware.ts
  // reimplements the same protection against the Origin header's
  // hostname (via CSRF_ALLOWED_HOSTNAMES) instead of the broken
  // scheme-sensitive comparison, so CSRF protection stays in place.
  security: { checkOrigin: false },
  // Dev-only floating toolbar (bottom-center) — no effect on production
  // builds, just noisy while iterating on the app's own bottom nav/toasts.
  devToolbar: { enabled: false },
  // compat:true aliases react/react-dom to preact/compat via Vite — the
  // officially supported way to run React component libraries (antd, for
  // the Ant Design table variant) inside a Preact-islands app without a
  // second UI framework actually being installed.
  integrations: [preact({ compat: true })],
  server: {
    port: 4321,
  },
  vite: {
    plugins: [tailwind()],
    server: {
      // Vite >=5.4 blocks dev-server requests whose Host header isn't a
      // known local host (DNS-rebinding protection). The Cloudflare Tunnel
      // fronting the dev instance forwards the public hostname as Host, so
      // it must be allowlisted explicitly. Dev-only: Vite's host check does
      // not apply to the production node adapter build.
      allowedHosts: TUNNEL_HOSTNAMES,
    },
  },
});
