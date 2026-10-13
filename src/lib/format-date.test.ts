import { describe, it, expect } from 'vitest';
import { formatRelativeDate, formatFriendlyDateTime, formatFullDateTime } from './format-date.js';

// A fixed reference point so the buckets are deterministic — every case
// below is expressed relative to this, never to the real clock.
const NOW = new Date('2031-09-12T14:30:00');

function at(iso: string) {
  return formatRelativeDate(iso, NOW);
}

describe('formatRelativeDate', () => {
  it('says "just now" under a minute', () => {
    expect(at('2031-09-12T14:30:00')).toBe('just now');
    expect(at('2031-09-12T14:29:01')).toBe('just now');
  });

  it('says "today" for anything else on the same calendar day', () => {
    expect(at('2031-09-12T14:28:00')).toBe('today');
    expect(at('2031-09-12T00:05:00')).toBe('today');
  });

  it('says "yesterday" by calendar day, not by elapsed hours', () => {
    expect(at('2031-09-11T23:50:00')).toBe('yesterday');
    expect(at('2031-09-11T00:01:00')).toBe('yesterday');
  });

  // The case the calendar-day rule exists for: barely 20 minutes elapsed,
  // but it is still the previous day and has to read as one.
  it('calls 20 minutes ago "yesterday" when the day rolled over', () => {
    expect(formatRelativeDate('2031-09-11T23:50:00', new Date('2031-09-12T00:10:00'))).toBe('yesterday');
  });

  it('counts days up to a week', () => {
    expect(at('2031-09-10T14:30:00')).toBe('2 days ago');
    expect(at('2031-09-07T09:00:00')).toBe('5 days ago');
    expect(at('2031-09-06T09:00:00')).toBe('6 days ago');
  });

  it('hands anything older to dayjs relativeTime', () => {
    expect(at('2031-09-05T09:00:00')).toBe('7 days ago');
    expect(at('2031-08-12T09:00:00')).toBe('a month ago');
    expect(at('2030-09-12T09:00:00')).toBe('a year ago');
  });

  it('handles a future timestamp rather than emitting a negative count', () => {
    expect(at('2031-09-14T14:30:00')).toBe('in 2 days');
  });

  it('returns an empty string for an unparseable value', () => {
    expect(at('not-a-date')).toBe('');
  });
});

// Guards on the two existing helpers, which had no tests of their own and
// are now imported by the same mobile card path.
describe('existing date helpers', () => {
  it('formatFriendlyDateTime drops the year and pads the time', () => {
    expect(formatFriendlyDateTime('2031-07-30T13:49:32')).toBe('Wednesday, 30/7 - 13:49');
  });

  it('formatFullDateTime keeps full precision', () => {
    expect(formatFullDateTime('2031-07-30T13:49:32')).toBe('Wednesday, July 30, 2031 · 13:49:32');
  });
});
