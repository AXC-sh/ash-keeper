// Items 18/19.1/19.2 — replaces antd's message.useMessage() (which needed a
// hook + a {contextHolder} render in every component that wanted to show a
// toast). A module-level pub-sub singleton instead: call notify.success(...)
// from anywhere, no hook/provider boilerplate at the call site. NotificationHost
// (mounted once in AppLayout) is the only subscriber that actually renders
// anything.
export type NotificationType = 'success' | 'error' | 'info';

export interface NotificationItem {
  id: number;
  type: NotificationType;
  text: string;
  duration: number;
  // Optional — set by call sites tied to a specific transaction/message so
  // clicking the toast can open the same popup clicking the row's Status
  // tag would (ApiCallModal). A live function reference, not serialized
  // data — notify.ts and NotificationHost run in the same browser context.
  onClick?: () => void;
  // HDD-TODO #359 — optional separate button (e.g. "Open Settings" on a
  // Firefly 401). Independent of onClick: its click never reaches it.
  action?: ToastAction;
}

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface NotifyOptions {
  duration?: number;
  onClick?: () => void;
  action?: ToastAction;
}

type Listener = (items: NotificationItem[]) => void;

let items: NotificationItem[] = [];
let nextId = 0;
const listeners = new Set<Listener>();

function emit() {
  for (const listener of listeners) listener(items);
}

const DEFAULT_DURATION_MS = 4500;

function push(type: NotificationType, text: string, opts: NotifyOptions = {}) {
  const id = nextId++;
  const duration = opts.duration ?? DEFAULT_DURATION_MS;
  items = [...items, { id, type, text, duration, onClick: opts.onClick, action: opts.action }];
  emit();
  setTimeout(() => dismissNotification(id), duration);
}

export function dismissNotification(id: number) {
  items = items.filter((i) => i.id !== id);
  emit();
}

export function subscribeNotifications(listener: Listener): () => void {
  listeners.add(listener);
  listener(items);
  return () => listeners.delete(listener);
}

export const notify = {
  success: (text: string, opts?: NotifyOptions) => push('success', text, opts),
  error: (text: string, opts?: NotifyOptions) => push('error', text, opts),
  info: (text: string, opts?: NotifyOptions) => push('info', text, opts),
};
