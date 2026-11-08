import { useState, useEffect } from 'preact/hooks';
import { Modal, Drawer, Tag } from 'antd';
import { useIsMobile } from './useIsMobile.js';
import { useSwipeToClose } from './useSwipeToClose.js';
import { useBalanceObfuscation } from './useBalanceObfuscation.js';
import { maskAmount, maskAmountsInText, isAmountKey } from '../lib/obfuscate.js';
import { selectChevronStyle } from './select-style.js';
import { KvpCard, KVP_GRID_STYLE_WIDE, isShortKvpValue } from './KvpCard.js';
import { FIELD_LABEL } from './TypeBuilder.js';
import type { FieldName } from '../lib/regex-builder.js';
// Type-only import — reuses the backend's own DiagnoseMatchResult shape
// (HDD-TODO #116 contract) instead of hand-duplicating it here. No runtime
// dependency on actions.ts; this file must not touch its implementation.
import type { DiagnoseMatchResult } from '../lib/actions.js';

export interface DiagnoseTargetMessage {
  id: number;
  bankSlug: string;
  smsBody: string;
  // null for a pending_triage row (Triage table) or an unmatched staged
  // bulk-import row — the dropdown then opens with no default selection.
  typeId: number | null;
}

interface Props {
  open: boolean;
  onClose: () => void;
  message: DiagnoseTargetMessage | null;
}

interface MessageTypeOption {
  id: number;
  name: string;
  direction: string;
  pattern: string;
}

const FIELD_ORDER: FieldName[] = ['amount', 'currency', 'from_account', 'to_account', 'card', 'date', 'time', 'available_balance'];

function Well({ children, dir, className }: { children: preact.ComponentChildren; dir?: 'auto' | 'ltr' | 'rtl'; className?: string }) {
  return (
    <pre
      dir={dir}
      className={className}
      style={{
        margin: 0,
        background: '#0a0908',
        border: '1px solid var(--color-border)',
        borderRadius: '6px',
        padding: '12px 14px',
        maxHeight: '240px',
        overflow: 'auto',
        boxShadow: 'inset 0 2px 6px rgba(0,0,0,0.5)',
        fontFamily: dir ? undefined : 'var(--font-mono)',
        fontSize: dir ? '0.9rem' : '0.8rem',
        lineHeight: '1.6',
        color: 'var(--color-text)',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
      }}
    >
      {children}
    </pre>
  );
}

// HDD-TODO #116 — visual diff for the "no match" case: highlights the
// substring the pattern actually matched (green) followed by the rest of
// the body starting where matching broke (red). `matchedPrefix` is a true
// literal substring of `smsBody` (see diagnosePattern in classify.ts), but
// can legitimately overshoot far past the segment that actually failed —
// e.g. when the last-good segment ends in an unconstrained greedy group
// like `(?<to_account>.+)` — see
// .claude/skills/diagnose-pattern-segment-overshoot/SKILL.md. This renders
// exactly what matchedPrefix says, no truncation/anchoring games to make it
// look "nicer" than the real regex semantics.
function MatchDiff({
  smsBody, matchedPrefix, obfuscate, knownAmounts,
}: {
  smsBody: string; matchedPrefix: string; obfuscate: boolean; knownAmounts: (string | null | undefined)[];
}) {
  // Masking is applied per-segment, after slicing — not to the whole
  // smsBody up front. matchedPrefix is a true literal substring of the
  // original (unmasked) smsBody per diagnosePattern's contract; masking
  // first would change string offsets (AMOUNT_MASK isn't the same length
  // as the real figure) and break the indexOf/slice alignment below.
  const mask = (s: string) => (obfuscate ? maskAmountsInText(s, knownAmounts) : s);
  const idx = matchedPrefix ? smsBody.indexOf(matchedPrefix) : -1;
  if (idx === -1) {
    return (
      <Well dir="auto" className="ak-sms-text">
        <span style={{ background: 'rgba(192, 80, 64, 0.35)', color: '#f0b8ab', borderRadius: '2px' }}>{mask(smsBody)}</span>
      </Well>
    );
  }
  const before = smsBody.slice(0, idx);
  const after = smsBody.slice(idx + matchedPrefix.length);
  return (
    <Well dir="auto" className="ak-sms-text">
      {before && <span style={{ color: 'var(--color-muted)' }}>{mask(before)}</span>}
      <span style={{ background: 'rgba(91, 117, 83, 0.35)', color: '#c8e6b8', borderRadius: '2px' }}>{mask(matchedPrefix)}</span>
      {after && <span style={{ background: 'rgba(192, 80, 64, 0.35)', color: '#f0b8ab', borderRadius: '2px' }}>{mask(after)}</span>}
    </Well>
  );
}

function SimpleGrid({ entries }: { entries: [string, string][] }) {
  if (entries.length === 0) return null;
  return (
    <div style={KVP_GRID_STYLE_WIDE}>
      {entries.map(([label, value]) => (
        <KvpCard key={label} label={label} value={value} half={isShortKvpValue(value)} dir="auto" />
      ))}
    </div>
  );
}

const SECTION_LABEL_STYLE: preact.JSX.CSSProperties = {
  color: 'var(--color-muted)', fontSize: '0.75rem', margin: '14px 0 6px',
  textTransform: 'uppercase', letterSpacing: '0.04em',
};

// HDD-TODO #116 — lets the owner pick any message type from a message's
// bank and see exactly why the SMS body did/didn't match that type's
// pattern. Pure diagnostic tool: never mutates the message (unlike
// Re-match, which is a real reclassification action) — see actions.ts's
// diagnoseMessageMatch for the read-only backend contract this consumes.
export function DiagnoseMatchModal({ open, onClose, message }: Props) {
  const isMobile = useIsMobile();
  const swipeScopeClass = useSwipeToClose(isMobile && open, onClose);
  const obfuscateBalance = useBalanceObfuscation();
  const [types, setTypes] = useState<MessageTypeOption[]>([]);
  const [loadingTypes, setLoadingTypes] = useState(false);
  const [selectedTypeId, setSelectedTypeId] = useState<number | null>(null);
  const [diagnosis, setDiagnosis] = useState<DiagnoseMatchResult | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);
  const [diagnoseError, setDiagnoseError] = useState<string | null>(null);

  // Default selection — the row's current type (Review/History/Ignored/a
  // previewed bulk-import row), or nothing yet (Triage). Re-runs whenever a
  // *different* message is targeted or the modal reopens, not on every
  // render — a user's mid-session type pick shouldn't get silently reset.
  useEffect(() => {
    if (open && message) setSelectedTypeId(message.typeId);
  }, [open, message?.id]);

  useEffect(() => {
    if (!open || !message) { setTypes([]); return; }
    let cancelled = false;
    setLoadingTypes(true);
    fetch(`/api/message-types?bank=${encodeURIComponent(message.bankSlug)}`)
      .then(async (res) => { if (!cancelled && res.ok) setTypes(await res.json()); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoadingTypes(false); });
    return () => { cancelled = true; };
  }, [open, message?.bankSlug]);

  useEffect(() => {
    if (!open || !message || selectedTypeId === null) {
      setDiagnosis(null);
      setDiagnoseError(null);
      return;
    }
    let cancelled = false;
    setDiagnosing(true);
    setDiagnoseError(null);
    fetch(`/api/messages/${message.id}/diagnose-match`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ typeId: selectedTypeId }),
    })
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) {
          setDiagnoseError(await res.text());
          setDiagnosis(null);
          return;
        }
        setDiagnosis(await res.json());
      })
      .catch((err) => { if (!cancelled) setDiagnoseError(String(err)); })
      .finally(() => { if (!cancelled) setDiagnosing(false); });
    return () => { cancelled = true; };
  }, [open, message?.id, selectedTypeId]);

  function handleTypeChange(e: Event) {
    const raw = (e.target as HTMLSelectElement).value;
    setSelectedTypeId(raw === '' ? null : Number(raw));
  }

  const selectedType = types.find((t) => t.id === selectedTypeId) ?? null;

  const title = (
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
      <span style={{ fontFamily: 'var(--font-mono)' }}>Diagnose match</span>
      {message && (
        <>
          <span style={{ color: 'var(--color-muted)' }}>•</span>
          <Tag style={{ fontFamily: 'var(--font-mono)', fontSize: '0.85rem', margin: 0 }} color="var(--color-border)">
            #{message.id}
          </Tag>
        </>
      )}
    </div>
  );

  const body = message ? (
    <>
      <label style={{ display: 'block', color: 'var(--color-label)', fontSize: '0.75rem', marginBottom: '4px' }}>
        Message type
      </label>
      <select
        value={selectedTypeId ?? ''}
        onChange={handleTypeChange}
        disabled={loadingTypes || types.length === 0}
        style={selectChevronStyle({
          width: '100%', boxSizing: 'border-box', marginBottom: '16px',
          background: '#0a0908', border: '1px solid var(--color-border)', borderRadius: '4px',
          padding: '8px 10px', color: 'var(--color-text)', fontSize: '0.875rem',
        })}
      >
        <option value="" disabled>
          {loadingTypes ? 'Loading types…' : types.length === 0 ? 'No message types for this bank' : 'Select a type…'}
        </option>
        {types.map((t) => (
          <option key={t.id} value={t.id}>{t.name} • {t.direction}</option>
        ))}
      </select>

      {selectedTypeId === null && (
        <p style={{ color: 'var(--color-muted)', fontSize: '0.85rem', margin: '0 0 16px', fontStyle: 'italic' }}>
          Pick a message type above to diagnose the match.
        </p>
      )}

      {diagnosing && (
        <p style={{ color: 'var(--color-muted)', fontSize: '0.85rem', margin: '0 0 16px' }}>Diagnosing…</p>
      )}

      {diagnoseError && (
        <p style={{ color: '#c05040', fontSize: '0.85rem', margin: '0 0 16px' }}>{diagnoseError}</p>
      )}

      {!diagnosing && !diagnoseError && diagnosis && (
        <div style={{ marginBottom: '18px' }}>
          <Tag
            color={diagnosis.matched ? 'success' : 'error'}
            style={{ fontFamily: 'var(--font-mono)', fontSize: '0.85rem', margin: '0 0 12px' }}
          >
            {diagnosis.matched ? 'Matched' : 'No match'}
          </Tag>

          {diagnosis.matched && (
            <>
              <div style={SECTION_LABEL_STYLE}>Raw capture groups</div>
              <SimpleGrid
                entries={Object.entries(diagnosis.groups ?? {})
                  .map(([k, v]) => [k, obfuscateBalance && isAmountKey(k) ? maskAmount(v) : v] as [string, string])}
              />
              <div style={SECTION_LABEL_STYLE}>Extracted fields</div>
              <SimpleGrid
                entries={FIELD_ORDER
                  .filter((f) => diagnosis.extracted?.[f] != null)
                  .map((f) => {
                    const v = diagnosis.extracted![f] as string;
                    return [FIELD_LABEL[f], obfuscateBalance && isAmountKey(f) ? maskAmount(v) : v] as [string, string];
                  })}
              />
            </>
          )}

          {!diagnosis.matched && diagnosis.failure && (
            <>
              <p style={{ color: 'var(--color-text)', fontSize: '0.85rem', margin: '0 0 10px' }}>
                Matching broke at segment #{diagnosis.failure.segmentIndex} — expected{' '}
                {diagnosis.failure.segmentKind === 'literal' ? 'literal text' : 'capture group'}:{' '}
                <code style={{ fontFamily: 'var(--font-mono)', color: 'var(--color-ember)' }}>
                  {diagnosis.failure.segmentLabel}
                </code>
              </p>
              <MatchDiff
                smsBody={message.smsBody}
                matchedPrefix={diagnosis.failure.matchedPrefix}
                obfuscate={obfuscateBalance}
                knownAmounts={[diagnosis.extracted?.amount, diagnosis.extracted?.available_balance]}
              />
            </>
          )}
        </div>
      )}

      <div style={SECTION_LABEL_STYLE}>SMS body</div>
      <Well dir="auto" className="ak-sms-text">
        {obfuscateBalance
          ? maskAmountsInText(message.smsBody, [diagnosis?.extracted?.amount, diagnosis?.extracted?.available_balance])
          : message.smsBody}
      </Well>

      <div style={SECTION_LABEL_STYLE}>Pattern</div>
      <Well>{selectedType ? selectedType.pattern : '—'}</Well>
    </>
  ) : null;

  if (isMobile) {
    return (
      <Drawer
        open={open}
        onClose={onClose}
        placement="bottom"
        title={title}
        size="85%"
        styles={{
          // Same ghosting fix as every other bottom sheet in the app — see
          // .claude/skills/antd-modal-mobile-bottom-sheet/SKILL.md.
          section: { borderRadius: '16px 16px 0 0', backgroundColor: 'var(--color-surface)' },
          body: { paddingBottom: 'calc(20px + env(safe-area-inset-bottom))' },
        }}
        classNames={{ body: swipeScopeClass }}
      >
        {body}
      </Drawer>
    );
  }

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      title={title}
      width={640}
      styles={{
        container: {
          backgroundColor: 'rgba(19, 17, 16, 0.75)',
          backdropFilter: 'blur(16px)',
          WebkitBackdropFilter: 'blur(16px)',
        },
      }}
    >
      {body}
    </Modal>
  );
}
