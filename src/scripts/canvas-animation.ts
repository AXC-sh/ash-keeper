// Ambient ember particle canvas — decorative, behind all page content.
// Respects prefers-reduced-motion and the ashkeeper-animation localStorage pref.
// Dispatching 'ashkeeper:animation-change' CustomEvent toggles it live.
//
// HDD-TODO #46 — a 'message:new' SSE event (the same event
// IncomingMessageToast.tsx/NavUnreadDots.tsx react to) triggers a temporary
// intensity boost: the ambient particles briefly brighten and a burst of
// extra, faster/brighter embers spawns, both decaying back to the normal
// baseline over a few seconds. This is a vanilla module script (no Preact
// lifecycle), so it subscribes via useSSE.ts's plain subscribeSSE() export
// rather than the useSSE() hook — see that file's comment on why this still
// shares the one connection every island already uses.
import { subscribeSSE, type SSEEvent } from '../components/useSSE.js';

interface Particle {
  x: number; y: number;
  vx: number; vy: number;
  size: number;
  life: number;
  maxLife: number;
}

const canvas = document.getElementById('ak-canvas') as HTMLCanvasElement | null;
if (!canvas) throw new Error('ak-canvas not found');

const ctx = canvas.getContext('2d');
if (!ctx) throw new Error('2d context unavailable');

let W = 0, H = 0;
let rafId: number | null = null;
const particles: Particle[] = [];
const COUNT = 25;

// Boost state — 0 (no boost) or the timestamp (performance.now()) the most
// recent 'message:new' event arrived. boostLevel() turns that into a 1→0
// decay curve; nothing here permanently mutates COUNT or the baseline
// particles' vx/vy, so "decays back to normal baseline" holds by
// construction rather than needing an explicit reset step.
const BOOST_DURATION_MS = 3200;
const BOOST_MAX_ALPHA_MULT = 1.9;
const BOOST_SPAWN_CHANCE_PER_FRAME = 0.16;
let boostTriggeredAt = 0;
const boostParticles: Particle[] = [];

function boostLevel(): number {
  if (boostTriggeredAt === 0) return 0;
  const elapsed = performance.now() - boostTriggeredAt;
  if (elapsed >= BOOST_DURATION_MS) {
    boostTriggeredAt = 0;
    return 0;
  }
  const t = elapsed / BOOST_DURATION_MS;
  return 1 - t * t; // quick flare-up, gentle ease-out fade
}

function spawnBoostParticle(): Particle {
  const maxLife = 70 + Math.random() * 50; // shorter-lived than ambient embers — a quick rise, not a lingering one
  return {
    x: Math.random() * W,
    y: H + 6,
    vx: (Math.random() - 0.5) * 0.6,
    vy: -(0.9 + Math.random() * 1.2), // faster than the 0.35–1.1 ambient range
    size: 1.5 + Math.random() * 1.8, // slightly bigger than ambient (1–2.4)
    life: 0,
    maxLife,
  };
}

function triggerBoost() {
  if (!shouldRun()) return; // respect prefers-reduced-motion / animation-off pref
  boostTriggeredAt = performance.now();
  if (rafId === null) start();
}

function shouldRun(): boolean {
  // HDD-TODO #68 — an explicit in-app choice (either direction) must win over
  // the OS-level prefers-reduced-motion signal, which otherwise silently
  // vetoed animations even after the user explicitly turned the Settings
  // toggle back on — the toggle would show "on" while the canvas stayed
  // dark, with no indication why. The media query is only consulted as the
  // *default* for a fresh browser/device with no stored preference yet.
  let stored: string | null = null;
  try { stored = localStorage.getItem('ashkeeper-animation'); } catch {}
  if (stored === 'off') return false;
  if (stored === 'on') return true;
  return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function resize() {
  W = canvas!.width = window.innerWidth;
  H = canvas!.height = window.innerHeight;
}

function spawnAt(y?: number): Particle {
  const maxLife = 220 + Math.random() * 180;
  return {
    x: Math.random() * W,
    y: y !== undefined ? y : H + 6,
    vx: (Math.random() - 0.5) * 0.35,
    vy: -(0.35 + Math.random() * 0.75),
    size: 1 + Math.random() * 1.4,
    life: 0,
    maxLife,
  };
}

function init() {
  particles.length = 0;
  for (let i = 0; i < COUNT; i++) {
    const p = spawnAt(Math.random() * H);
    p.life = Math.random() * p.maxLife;
    particles.push(p);
  }
}

function frame() {
  rafId = null;
  ctx!.clearRect(0, 0, W, H);

  const level = boostLevel();
  const alphaMult = 1 + level * (BOOST_MAX_ALPHA_MULT - 1);

  for (const p of particles) {
    p.life++;
    p.x += p.vx;
    p.y += p.vy;
    p.vx += (Math.random() - 0.5) * 0.04; // gentle lateral drift

    const t = p.life / p.maxLife;
    // Fade in 0–15%, hold 15–72%, fade out 72–100%
    let a: number;
    if (t < 0.15) a = t / 0.15;
    else if (t > 0.72) a = (1 - t) / 0.28;
    else a = 1;
    a *= 0.13; // max ~13% opacity — ambient, not distracting
    a *= alphaMult; // brief brighten while a new-transaction boost is active

    ctx!.beginPath();
    ctx!.arc(p.x, p.y, p.size, 0, Math.PI * 2);
    ctx!.fillStyle = `rgba(240,192,64,${a.toFixed(3)})`;
    ctx!.fill();

    if (p.life >= p.maxLife || p.y < -8) {
      Object.assign(p, spawnAt());
    }
  }

  // Boost-only particles — spawned on 'message:new', not part of the steady
  // COUNT pool, and spliced out (not recycled) on death so the extra
  // particle count itself decays back to zero rather than needing a reset.
  if (level > 0 && Math.random() < level * BOOST_SPAWN_CHANCE_PER_FRAME) {
    boostParticles.push(spawnBoostParticle());
  }
  for (let i = boostParticles.length - 1; i >= 0; i--) {
    const p = boostParticles[i];
    p.life++;
    p.x += p.vx;
    p.y += p.vy;
    p.vx += (Math.random() - 0.5) * 0.05;

    const t = p.life / p.maxLife;
    let a: number;
    if (t < 0.12) a = t / 0.12;
    else if (t > 0.65) a = (1 - t) / 0.35;
    else a = 1;
    a *= 0.24; // hotter/brighter than the ~13% ambient baseline

    ctx!.beginPath();
    ctx!.arc(p.x, p.y, p.size, 0, Math.PI * 2);
    ctx!.fillStyle = `rgba(255,148,42,${a.toFixed(3)})`; // hotter orange than the ambient amber
    ctx!.fill();

    if (p.life >= p.maxLife || p.y < -8) {
      boostParticles.splice(i, 1);
    }
  }

  if (!document.hidden) {
    rafId = requestAnimationFrame(frame);
  }
}

function start() {
  if (rafId !== null) return;
  if (particles.length === 0) init();
  rafId = requestAnimationFrame(frame);
}

function stop() {
  if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
  ctx!.clearRect(0, 0, W, H);
}

// Event wiring
resize();
window.addEventListener('resize', resize);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
  } else if (shouldRun()) {
    // A backgrounded tab can have its canvas backing store discarded by the
    // browser under memory pressure (observed intermittently — the canvas
    // element survives but comes back blank/zero-sized). resize() re-reads
    // the current viewport into canvas.width/height, which recreates the
    // backing store; without it a stale W/H from before backgrounding can
    // leave the canvas effectively un-drawable until the next window resize.
    resize();
    start();
  }
});

window.addEventListener('ashkeeper:animation-change', (e: Event) => {
  const { enabled } = (e as CustomEvent<{ enabled: boolean }>).detail;
  if (enabled) start();
  else stop();
});

// New-transaction ember boost — same 'message:new' SSE event
// IncomingMessageToast.tsx/NavUnreadDots.tsx already key off of. No
// unsubscribe: this script has no unmount hook (top-level module script, one
// instance per full page load), so the listener simply lives for the page's
// lifetime, same as the other listeners registered in this section.
subscribeSSE((e: SSEEvent) => {
  if (e.type === 'message:new') triggerBoost();
});

if (shouldRun()) {
  init();
  start();
}
