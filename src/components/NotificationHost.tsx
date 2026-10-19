import { useState, useEffect } from 'preact/hooks';
import { subscribeNotifications, dismissNotification, type NotificationItem } from './notify.js';
import { EstusFlaskIcon } from './EstusFlaskIcon.jsx';

const PALETTE: Record<NotificationItem['type'], { border: string; text: string; liquid: string }> = {
  success: { border: 'var(--color-success)', text: '#9fd08a', liquid: '#7a9f6a' },
  error: { border: 'var(--color-danger)', text: '#e08a75', liquid: '#c0503a' },
  info: { border: 'var(--color-border)', text: 'var(--color-text)', liquid: '#f0c040' },
};

interface Ember {
  left: number;
  size: number;
  duration: number;
  delay: number;
}

function generateEmbers(): Ember[] {
  return Array.from({ length: 5 }, () => ({
    left: 8 + Math.random() * 84,
    size: 2 + Math.random() * 2.5,
    duration: 2.2 + Math.random() * 1.6,
    delay: Math.random() * 2,
  }));
}

function EstusToast({ item, onDismiss }: { item: NotificationItem; onDismiss: () => void }) {
  const [embers] = useState(generateEmbers);
  const palette = PALETTE[item.type];

  return (
    <div
      style={{
        position: 'relative', overflow: 'hidden',
        minWidth: '280px', maxWidth: '400px',
        background: 'rgba(19, 17, 16, 0.94)',
        border: `1px solid ${palette.border}`,
        borderRadius: '8px',
        padding: '12px 14px',
        display: 'flex', alignItems: 'center', gap: '10px',
        boxShadow: '0 4px 20px rgba(0,0,0,0.6)',
        animation: 'estus-toast-in 0.25s ease-out',
      }}
    >
      <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden', borderRadius: '8px' }}>
        {embers.map((e, i) => (
          <span
            key={i}
            style={{
              position: 'absolute', left: `${e.left}%`, bottom: '-6px',
              width: `${e.size}px`, height: `${e.size}px`, borderRadius: '50%',
              background: 'radial-gradient(circle, rgba(240,192,64,0.55), transparent 70%)',
              animation: `ember-float ${e.duration}s ease-in ${e.delay}s infinite`,
            }}
          />
        ))}
      </div>

      <EstusFlaskIcon durationMs={item.duration} color={palette.liquid} />

      <span
        dir="auto"
        onClick={item.onClick}
        title={item.onClick ? 'Click to inspect the Firefly API call' : undefined}
        style={{
          position: 'relative', color: palette.text, fontSize: '0.85rem', flex: 1, lineHeight: 1.4,
          cursor: item.onClick ? 'pointer' : 'default',
        }}
      >
        {item.text}
      </span>

      {item.action && (
        <button
          type="button"
          class="ak-toast-action-btn"
          onClick={(e: MouseEvent) => { e.stopPropagation(); item.action!.onClick(); onDismiss(); }}
        >
          {item.action.label}
        </button>
      )}

      <button
        onClick={(e: MouseEvent) => { e.stopPropagation(); onDismiss(); }}
        aria-label="Dismiss"
        style={{
          position: 'relative', background: 'none', border: 'none', color: 'var(--color-muted)',
          cursor: 'pointer', fontSize: '1rem', lineHeight: 1, padding: '2px 4px', flexShrink: 0,
        }}
      >
        ×
      </button>
    </div>
  );
}

export function NotificationHost() {
  const [items, setItems] = useState<NotificationItem[]>([]);

  useEffect(() => subscribeNotifications(setItems), []);

  if (items.length === 0) return null;

  return (
    <div
      class="ak-notification-host"
      style={{
        position: 'fixed', zIndex: 2000,
        display: 'flex', flexDirection: 'column-reverse', gap: '10px',
        pointerEvents: 'none',
      }}
    >
      {items.map((item) => (
        <div key={item.id} style={{ pointerEvents: 'auto' }}>
          <EstusToast item={item} onDismiss={() => dismissNotification(item.id)} />
        </div>
      ))}
    </div>
  );
}
