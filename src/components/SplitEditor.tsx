import { useState, useRef, useEffect, useLayoutEffect } from 'preact/hooks';
import { createTransitionTokens, planSwap } from './swap-transition.js';
import { Button, Input, AutoComplete, Select, Tooltip } from 'antd';
import { PlusOutlined, CloseOutlined, ApartmentOutlined, LoadingOutlined, FileDoneOutlined, DeleteOutlined } from '@ant-design/icons';
import { useIsMobile } from './useIsMobile.js';
import { checkDraftSplit, isPositiveDecimal, addPart, halfOfTotal, type DraftSplitPart } from './split-amounts.js';

// HDD-TODO #330 — the Review/History edit dialog's split-parts editor.
// Renders in place of the single Category/Tags fields. Shared by
// ReviewTable and HistoryTable so both dialogs stay identical.
//
// Parts are stacked blocks, not a table: a Modal ~520px wide cannot hold
// four fields per part at the 16px-per-column table minimum, and the same
// stacked shape is what the mobile Drawer needs anyway (one part per block,
// no horizontal scroll). The last part is the remainder: read-only, computed
// live from the total, so parts can never fail to sum.
//
// Category/Tags controls are the same AutoComplete/Select configs the
// single-field dialog uses (no custom getPopupContainer — the dialog's
// existing fields don't set one either).

// antd's own tokens (theme.getDesignToken): motionDurationSlow 0.3s and
// motionEaseInOut cubic-bezier(0.645, 0.045, 0.355, 1) — one symmetric curve,
// so a single height animation cannot overshoot or reverse.
const SWAP_MS = 300;
const SWAP_EASE = 'cubic-bezier(0.645, 0.045, 0.355, 1)';

/**
 * HDD-TODO #330 — the Split / unsplit swap. ONE wrapper whose height animates
 * from the old content's height to the new content's (FLIP): the content is
 * swapped immediately, so only one block is ever in the layout (no two blocks
 * fighting over height, no overshoot), and the incoming content fades in.
 *
 * Lifecycle rules (each one is a bug QA recorded on the earlier Collapse):
 * - every deferred callback checks a transition token, so a toggle mid-flight
 *   (or an unmount) makes the old callbacks inert;
 * - completion is timeout-backed, never transitionend alone;
 * - a toggle mid-flight starts from the wrapper's current rendered height;
 * - when done, height/overflow are cleared, so later content changes (Add
 *   part, a validation message) are not clipped and focus rings are not clipped.
 * `swapKey` is the discriminator; changing it triggers the animation. No
 * animation on first mount (the dialog opening already split) or with
 * prefers-reduced-motion.
 */
export function SwapRegion({ swapKey, children }: { swapKey: string; children: preact.ComponentChildren }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const tokens = useRef(createTransitionTokens()).current;
  const lastHeight = useRef(0);
  const lastKey = useRef(swapKey);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const animating = useRef(false);
  // Render runs BEFORE Preact patches the DOM, so on a key change the wrapper
  // still holds the OLD content here: read its true height now (more exact
  // than the last-commit snapshot, e.g. after a TextArea auto-grew).
  const fromAtRender = useRef<number | null>(null);
  if (lastKey.current !== swapKey && wrapRef.current) fromAtRender.current = wrapRef.current.getBoundingClientRect().height;

  const clearTimer = () => { if (timer.current !== null) { clearTimeout(timer.current); timer.current = null; } };
  const settle = () => {
    const wrap = wrapRef.current, content = contentRef.current;
    animating.current = false;
    clearTimer();
    if (wrap) { wrap.style.transition = ''; wrap.style.height = ''; wrap.style.overflow = ''; }
    if (content) { content.style.transition = ''; content.style.opacity = ''; }
  };

  useLayoutEffect(() => {
    const wrap = wrapRef.current, content = contentRef.current;
    if (!wrap || !content) return;
    if (lastKey.current !== swapKey) {
      lastKey.current = swapKey;
      const from = fromAtRender.current ?? lastHeight.current;
      fromAtRender.current = null;
      const to = content.offsetHeight; // natural height of the NEW content
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const token = tokens.begin();
      clearTimer();
      if (planSwap(from, to, reduced) === 'skip') {
        settle();
      } else {
        animating.current = true;
        // Pin the OLD height before first paint, then (next frame, after the
        // pinned state has been laid out once) release to the new height.
        wrap.style.transition = 'none';
        wrap.style.overflow = 'hidden';
        wrap.style.height = `${from}px`;
        content.style.transition = 'none';
        content.style.opacity = '0';
        void wrap.offsetHeight; // commit the pinned state
        wrap.style.transition = `height ${SWAP_MS}ms ${SWAP_EASE}`;
        wrap.style.height = `${to}px`;
        content.style.transition = `opacity ${SWAP_MS * 0.6}ms ease-out ${SWAP_MS * 0.1}ms`;
        content.style.opacity = '1';
        timer.current = setTimeout(() => { if (tokens.isCurrent(token)) settle(); }, SWAP_MS + 50);
      }
    }
    if (!animating.current) lastHeight.current = wrap.offsetHeight;
  });

  // Content changes outside a swap (Add part, validation text) keep lastHeight current.
  useEffect(() => () => { tokens.cancelAll(); clearTimer(); }, []);

  return (
    <div ref={wrapRef}>
      <div ref={contentRef}>{children}</div>
    </div>
  );
}

const labelStyle = { display: 'block', color: 'var(--color-label)', fontSize: '0.75rem', marginBottom: '4px' } as const;


const ghostBtnStyle = {
  padding: '4px 12px', border: '1px solid var(--color-border)', borderRadius: '4px',
  background: 'transparent', color: 'var(--color-muted)', cursor: 'pointer', fontSize: '0.75rem',
  display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0,
} as const;

const plainIconBtn = {
  background: 'none', border: 'none', color: 'var(--color-muted)', cursor: 'pointer',
  fontSize: '0.9rem', padding: '2px 4px', display: 'flex', alignItems: 'center', borderRadius: '4px',
} as const;

/**
 * Cancel · Split · Save. Split shows only while the row is unsplit; once
 * split, the editor's own Add part / remove controls take over. Wraps rather
 * than shrinking or dropping a button on a narrow Drawer (Save's label in
 * History is long enough that three buttons don't fit 390px in one row).
 * The disabled reason goes in a Tooltip around a span — a disabled button
 * fires no hover events of its own.
 */
export function EditDialogFooter({ onCancel, onSave, saving, saveBlocked, saveLabel, split }: {
  onCancel: () => void;
  onSave: () => void;
  saving: boolean;
  saveBlocked: boolean;
  saveLabel: string;
  split: { show: boolean; disabledReason: string | null; onClick: () => void };
}) {
  const splitTitle = split.disabledReason ?? 'Split this charge into several categories/tags in one Firefly transaction';
  return (
    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
      <Button icon={<CloseOutlined />} onClick={onCancel}>Cancel</Button>
      {split.show && (
        <Tooltip title={split.disabledReason ?? undefined}>
          <span style={{ display: 'inline-block' }}>
            <Button
              icon={<ApartmentOutlined />}
              disabled={split.disabledReason !== null}
              title={splitTitle}
              aria-label={splitTitle}
              onClick={split.onClick}
            >
              Split
            </Button>
          </span>
        </Tooltip>
      )}
      <Button
        type="primary"
        icon={saving ? <LoadingOutlined /> : <FileDoneOutlined />}
        disabled={saving || saveBlocked}
        onClick={onSave}
      >
        {saveLabel}
      </Button>
    </div>
  );
}

export function SplitEditor({ total, currency, defaultNote, parts, onChange, onUnsplit, categories, tags }: {
  total: string;
  currency: string;
  /** The transaction's own custom note: what the server falls back to when a part's note is empty. */
  defaultNote: string;
  parts: DraftSplitPart[];
  onChange: (parts: DraftSplitPart[]) => void;
  /** Called instead of onChange when removal leaves a single part; receives that part. */
  onUnsplit: (remaining: DraftSplitPart) => void;
  categories: string[];
  tags: string[];
}) {
  // Same hook that picks Modal vs Drawer in the tables, so the stack switches at exactly that point.
  const isMobile = useIsMobile();
  const [focusValue, setFocusValue] = useState('');
  const check = checkDraftSplit(total, parts);
  const lastIdx = parts.length - 1;
  const halfAmount = parts.length === 2 ? halfOfTotal(total) : null;
  const halfDisabledReason = parts.length !== 2 ? 'Only for two parts' : halfAmount === null ? 'Enter a valid total first' : null;

  const patch = (i: number, p: Partial<DraftSplitPart>) =>
    onChange(parts.map((part, j) => (j === i ? { ...part, ...p } : part)));
  const remove = (i: number) => {
    const next = parts.filter((_, j) => j !== i);
    if (next.length < 2) onUnsplit(next[0]);
    else onChange(next);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      {/* Same header shape as a Settings → Banks section: ember name left,
          outlined ghost button right (padding/border/radius/colour/size copied
          from its "New Template" button). */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px', gap: '8px' }}>
        {/* 1.1rem = the page-heading size (ReviewTable/HistoryTable h2); was 0.875rem. */}
        <span style={{ color: 'var(--color-ember)', fontSize: '1.1rem', fontWeight: 500 }}>Split into parts</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          {/* Tooltip around a span: a disabled button fires no hover events. */}
          <Tooltip title={halfDisabledReason ?? undefined}>
            <span style={{ display: 'inline-flex' }}>
              <button
                type="button"
                disabled={halfDisabledReason !== null}
                onClick={() => halfAmount && onChange(parts.map((p, j) => (j === 0 ? { ...p, amount: halfAmount } : p)))}
                style={{ ...ghostBtnStyle, cursor: halfDisabledReason ? 'not-allowed' : 'pointer' }}
              >
                50:50
              </button>
            </span>
          </Tooltip>
          <button type="button" onClick={() => onChange(addPart(parts))} style={ghostBtnStyle}>
            <PlusOutlined /> Add part
          </button>
        </span>
      </div>
      {/* Plain 1px rule in the app's border colour (var(--color-border), the same
          one ApiCallModal's cards/wells draw) between the heading row and Part 1.
          ApiCallModal has no divider element to reuse — see the #330 report. */}
      <div style={{ borderTop: '1px solid var(--color-border)', marginBottom: '12px' }} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        {parts.map((part, i) => {
          const isLast = i === lastIdx;
          const amountInvalid = !isLast && part.amount.trim() !== '' && !isPositiveDecimal(part.amount.trim());
          return (
            <div
              key={i}
              className="ak-list-card"
              // HDD-TODO #330 — .ak-list-card's 10px vertical padding suits the
              // Settings cards' single text line (text has half-leading around
              // it). A part card ends in a bordered TextArea, so its visible
              // bottom inset is exactly the padding; 14px matches the
              // horizontal inset. Scoped here so the shared class (and the
              // Settings -> Banks cards) stay as they are. The Note TextArea is
              // vertical-align: bottom in antd, so there is no baseline gap or
              // trailing margin to cancel.
              style={{ display: 'flex', flexDirection: 'column', gap: '12px', paddingBottom: '14px' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>
                  <span style={{ color: 'var(--color-text)', fontSize: '0.875rem', fontWeight: 500 }}>Part {i + 1}</span>
                  {isLast && <span style={{ color: 'var(--color-muted)', fontSize: '0.8rem' }}> • remainder</span>}
                </span>
                {!isLast && (
                  <button
                    type="button"
                    title={`Remove part ${i + 1}`}
                    aria-label={`Remove part ${i + 1}`}
                    onClick={() => remove(i)}
                    style={plainIconBtn}
                  >
                    <DeleteOutlined />
                  </button>
                )}
              </div>
            <div>
                <label style={labelStyle}>Amount</label>
                {isLast ? (
                  <Input
                    readOnly
                    value={check.rest ? `${check.rest} (rest)` : '— (rest)'}
                    style={{ fontFamily: 'var(--font-mono)' }}
                    aria-label="Remainder amount (computed)"
                  />
                ) : (
                  <Input
                    inputMode="decimal"
                    status={amountInvalid ? 'error' : undefined}
                    value={part.amount}
                    onChange={(e: { target: { value: string } }) => patch(i, { amount: e.target.value })}
                    style={{ fontFamily: 'var(--font-mono)' }}
                  />
                )}
            </div>
            {/* Category | Tags 50/50 on desktop, stacked on phones. minmax(0,…) so a long tag
                chip wraps inside its own Select instead of widening the column. */}
            <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : 'minmax(0, 1fr) minmax(0, 1fr)', gap: '12px' }}>
              <div>
                <label style={labelStyle}>Category</label>
                <AutoComplete
                  className="ak-ellipsis-input"
                  value={part.category}
                  options={categories.map(c => ({ value: c }))}
                  onChange={(v: string) => patch(i, { category: v })}
                  onFocus={() => setFocusValue(part.category)}
                  filterOption={(input: string, option?: { value: string }) =>
                    input === focusValue || (option?.value ?? '').toLowerCase().includes(input.toLowerCase())}
                  style={{ width: '100%' }}
                />
              </div>
              <div>
              <label style={labelStyle}>Tags</label>
              <Select
                mode="tags"
                value={part.tags}
                options={tags.map(t => ({ value: t }))}
                onChange={(v: string[]) => patch(i, { tags: v })}
                style={{ width: '100%' }}
                tokenSeparators={[',']}
              />
              </div>
            </div>
            <div>
              <label style={labelStyle}>Note</label>
              {/* Same control as the dialog's own Note field. */}
              <Input.TextArea
                dir="auto"
                value={part.note}
                placeholder={defaultNote.trim() ? `Default: ${defaultNote.trim()}` : 'Optional'}
                onChange={(e: { target: { value: string } }) => patch(i, { note: e.target.value })}
                autoSize={{ minRows: 2, maxRows: 3 }}
              />
            </div>
          </div>
        );
      })}
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', marginTop: '12px' }}>
        {!check.ok && check.error ? (
          <span role="alert" style={{ color: 'var(--color-danger)', fontSize: '0.75rem', flex: '1 1 200px' }}>{check.error}</span>
        ) : <span />}
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.85rem', marginLeft: 'auto' }}>Total {total.trim() || '—'} {currency}</span>
      </div>
    </div>
  );
}
