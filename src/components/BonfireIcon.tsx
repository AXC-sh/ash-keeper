// Dark Souls bonfire motif for empty states — sword planted in embers, in
// the AMOLED/ember palette already used by the canvas particle animation
// (Phase 5). "Ashkeeper" branding, not a generic inbox glyph.
export function BonfireIcon({ size = 72 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
      <ellipse cx="32" cy="52" rx="18" ry="4" fill="#1a1815" />
      <ellipse cx="32" cy="50.5" rx="13" ry="2.5" fill="var(--color-border)" />
      <path d="M22 47 L26 49 L24 44 L29 46 L27 40" stroke="#5a4632" strokeWidth="1.5" fill="none" strokeLinecap="round" />
      <path d="M42 47 L38 49 L40 44 L35 46 L37 40" stroke="#5a4632" strokeWidth="1.5" fill="none" strokeLinecap="round" />
      <g>
        <path d="M32 10 L34.5 38 L32 42 L29.5 38 Z" fill="var(--color-muted)" />
        <path d="M32 10 L33.2 38 L32 40 L30.8 38 Z" fill="#c9c0af" />
        <rect x="27" y="38" width="10" height="2.5" rx="1" fill="var(--color-border)" />
        <rect x="30.5" y="40.5" width="3" height="8" rx="1" fill="#2a241d" />
      </g>
      <g opacity="0.9">
        <path d="M32 18 C28 22 27 27 30 31 C29 27 31 25 32 23 C33 25 35 27 34 31 C37 27 36 22 32 18 Z" fill="var(--color-ember)" />
        <path d="M32 23 C30 26 30 29 32 31 C31 29 32 27 32 26 C33 27 34 29 33 31 C35 29 34 26 32 23 Z" fill="var(--color-text)" />
      </g>
      <circle cx="24" cy="34" r="1" fill="var(--color-ember)" opacity="0.7" />
      <circle cx="41" cy="30" r="1.2" fill="var(--color-ember)" opacity="0.6" />
      <circle cx="37" cy="20" r="0.8" fill="var(--color-ember)" opacity="0.8" />
    </svg>
  );
}
