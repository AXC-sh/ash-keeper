import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime.js';

// Extended once, at module scope — dayjs plugins are global to the dayjs
// instance, so re-extending per call would be wasted work.
dayjs.extend(relativeTime);

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

// "Monday, 30/7 - 13:49" — compact, no year, day/month without leading
// zeros. Table-cell display; pair with formatFullDateTime in a tooltip for
// the precise value this necessarily drops.
export function formatFriendlyDateTime(iso: string): string {
  const d = new Date(iso);
  return `${WEEKDAYS[d.getDay()]}, ${d.getDate()}/${d.getMonth() + 1} - ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

// "Wednesday, July 30, 2031 · 13:49:32" — full precision for the hover tooltip.
export function formatFullDateTime(iso: string): string {
  const d = new Date(iso);
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  return `${WEEKDAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()} · ${time}`;
}

// HDD-TODO #242 — the mobile card shows a relative label instead of the
// compact absolute one, with formatFullDateTime behind a tap-popover for
// the precise value (a phone has no hover, so the desktop Tooltip that
// normally carries it is unreachable there).
//
// Day buckets rather than raw dayjs.fromNow() for the first week: fromNow()
// renders yesterday as "a day ago" and this morning as "8 hours ago", which
// reads as precision the label isn't trying to give. Past a week the exact
// day count stops being useful ("23 days ago" tells you less than "a month
// ago"), so dayjs's own relativeTime takes over from there. `now` is a
// parameter, not a Date.now() call inside, so the buckets are testable.
export function formatRelativeDate(iso: string, now: Date = new Date()): string {
  const then = dayjs(iso);
  if (!then.isValid()) return '';
  const ref = dayjs(now);

  const seconds = ref.diff(then, 'second');
  if (seconds >= 0 && seconds < 60) return 'just now';

  // Calendar-day difference, not elapsed hours: 23:50 -> 00:10 is
  // "yesterday", even though barely 20 minutes passed.
  const days = ref.startOf('day').diff(then.startOf('day'), 'day');
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days > 1 && days < 7) return `${days} days ago`;

  return then.from(ref);
}
