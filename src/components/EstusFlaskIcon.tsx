import { useState } from 'preact/hooks';

interface Props {
  size?: number;
  durationMs: number;
  color?: string;
}

// Dark Souls estus-flask motif, same inline-SVG convention as BonfireIcon —
// the liquid drains (scaleY 1 -> 0, transform-origin at the base) over the
// notification's own duration, doubling as its progress indicator instead
// of a generic countdown bar.
export function EstusFlaskIcon({ size = 20, durationMs, color = '#f0c040' }: Props) {
  const [clipId] = useState(() => `estus-clip-${Math.random().toString(36).slice(2)}`);
  const bodyPath = 'M8 6 H16 V10 C20 12 21 16 21 20 C21 26.5 17 31 12 31 C7 31 3 26.5 3 20 C3 16 4 12 8 10 Z';

  return (
    <svg
      width={size}
      height={size * (34 / 24)}
      viewBox="0 0 24 34"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      style={{ flexShrink: 0 }}
    >
      <defs>
        <clipPath id={clipId}>
          <path d={bodyPath} />
        </clipPath>
      </defs>
      <g clip-path={`url(#${clipId})`}>
        <rect
          x="2" y="6" width="20" height="26"
          fill={color}
          style={{
            transformOrigin: '12px 32px',
            animation: `estus-drain ${durationMs}ms linear forwards`,
          }}
        />
      </g>
      <path d={bodyPath} stroke="var(--color-muted)" stroke-width="1.5" fill="none" />
      <rect x="7.5" y="3" width="9" height="4" rx="1.5" fill="var(--color-border)" stroke="var(--color-muted)" stroke-width="1" />
    </svg>
  );
}
