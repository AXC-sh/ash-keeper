// New message arrival toast — global side-effect listener, mounted once in
// AppLayout.astro alongside NotificationHost so it fires regardless of
// which page (Review/History/Triage/Ignored/Settings) the user currently
// has open. Distinct from the per-table useSSE() calls in
// ReviewTable/HistoryTable/etc., which are scoped to refetching their own
// rows.
//
// Item #10 — clicking the toast now opens SmsBodyModal for that message
// (this component renders the modal itself, hence client:only="preact" in
// AppLayout.astro — see the comment there). The SSE payload only carries
// { id, status }, so the click handler fetches the full row via
// /api/messages?id=<id> (added alongside this change) before opening the
// modal; there's a brief gap between click and the modal appearing rather
// than an explicit loading spinner — acceptable per the plan, the fetch is
// a single indexed row lookup.
import { useState } from 'preact/hooks';
import { useSSE, type SSEEvent } from './useSSE.js';
import { notify } from './notify.js';
import { SmsBodyModal } from './SmsBodyModal.jsx';
import { requestJumpToRow } from './jumpToRow.js';

function describeOutcome(status: string | undefined): { text: string; kind: 'success' | 'info' } {
  switch (status) {
    case 'auto_approved':
      return { text: 'New message received — matched a type and was auto-approved', kind: 'success' };
    case 'pending_review':
      return { text: 'New message received — matched a type, awaiting review', kind: 'success' };
    case 'ignored':
      return { text: 'New message received — matched an ignore rule', kind: 'info' };
    case 'pending_triage':
      return { text: 'New message received — needs manual classification in Triage', kind: 'info' };
    default:
      return { text: 'New message received', kind: 'info' };
  }
}

// Mirrors NavUnreadDots.tsx's identical map (status -> the tab/table that
// status's row lands on) — kept local rather than shared, the two
// components' failure modes if this drifts are independent and small
// enough (a missing dot vs. a missing jump-to-row button) that a shared
// import wasn't worth the coupling.
const STATUS_TO_TAB: Record<string, 'review' | 'history' | 'triage' | 'ignored'> = {
  pending_review: 'review',
  post_failed: 'review',
  approved: 'history',
  auto_approved: 'history',
  pending_triage: 'triage',
  ignored: 'ignored',
};

interface ToastMessage {
  id: number;
  status: string;
  smsBody: string;
  rawPayload: string | null;
  typeName: string | null;
  extractedAmount: string | null;
  extractedCurrency: string | null;
  extractedCard: string | null;
  extractedFromAccount: string | null;
  extractedToAccount: string | null;
  extractedDate: string | null;
  extractedTime: string | null;
}

interface Props {
  activeTab?: 'review' | 'history' | 'triage' | 'ignored';
}

export function IncomingMessageToast({ activeTab }: Props) {
  const [modalTarget, setModalTarget] = useState<ToastMessage | null>(null);

  async function openModal(id: number) {
    const res = await fetch(`/api/messages?id=${id}`);
    if (!res.ok) {
      notify.error('Could not load that message — it may have been deleted.');
      return;
    }
    const rows: ToastMessage[] = await res.json();
    const msg = rows[0];
    if (!msg) {
      notify.error('That message no longer exists.');
      return;
    }
    setModalTarget(msg);
  }

  useSSE((ev: SSEEvent) => {
    if (ev.type !== 'message:new') return;
    const { text, kind } = describeOutcome(ev.status);
    const id = ev.id;
    const onClick = id !== undefined ? () => void openModal(id) : undefined;
    if (kind === 'success') {
      notify.success(text, { onClick });
    } else {
      notify.info(text, { onClick });
    }
  });

  // Only offer "jump to row" when the message's status maps to the table
  // on the page currently open — there's no cross-page navigation here
  // (see jumpToRow.ts's own comment), so on any other page the button is
  // simply omitted rather than doing nothing when clicked.
  const canJumpToRow = !!modalTarget && STATUS_TO_TAB[modalTarget.status] === activeTab;

  return (
    <SmsBodyModal
      open={modalTarget !== null}
      onClose={() => setModalTarget(null)}
      messageId={modalTarget?.id ?? 0}
      smsBody={modalTarget?.smsBody ?? null}
      rawPayload={modalTarget?.rawPayload ?? null}
      typeName={modalTarget?.typeName ?? null}
      extractedAmount={modalTarget?.extractedAmount ?? null}
      extractedCurrency={modalTarget?.extractedCurrency ?? null}
      extractedCard={modalTarget?.extractedCard ?? null}
      extractedFromAccount={modalTarget?.extractedFromAccount ?? null}
      extractedToAccount={modalTarget?.extractedToAccount ?? null}
      extractedDate={modalTarget?.extractedDate ?? null}
      extractedTime={modalTarget?.extractedTime ?? null}
      onJumpToRow={canJumpToRow ? () => {
        requestJumpToRow(modalTarget!.id);
        setModalTarget(null);
      } : undefined}
    />
  );
}
