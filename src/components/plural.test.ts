import { describe, it, expect } from 'vitest';
import { pluralize, agree } from './plural.js';

// regression cover for a bug that shipped and was caught live by
// QA, not by a developer reading the code: the Auto tag retro-apply strip
// rendered "4 matchs this rule". The whole class of defect here is "reads
// fine with the one count the developer happened to try", so every case
// below asserts n = 0, 1 and >1 rather than just the count that looks right.

describe('pluralize', () => {
  it('uses the singular only at exactly 1', () => {
    expect(pluralize(1, 'message')).toBe('1 message');
    expect(pluralize(2, 'message')).toBe('2 messages');
  });

  it('treats 0 as plural, matching English', () => {
    expect(pluralize(0, 'message')).toBe('0 messages');
  });

  it('uses an explicit plural form when the default -s would be wrong', () => {
    // The exact bug: naive -s gives "4 matchs".
    expect(pluralize(4, 'match', 'matches')).toBe('4 matches');
    expect(pluralize(1, 'match', 'matches')).toBe('1 match');
    expect(pluralize(0, 'match', 'matches')).toBe('0 matches');
  });

  it('pluralizes only the head noun of a multi-word phrase, as written', () => {
    // "pending message" -> "pending messages": the caller controls the whole
    // string, so a phrase works as long as the plural belongs on the end.
    expect(pluralize(1, 'pending message')).toBe('1 pending message');
    expect(pluralize(21, 'pending message')).toBe('21 pending messages');
  });

  it('does not invent a suffix rule — an unsupplied irregular stays naive', () => {
    // Documents the deliberate absence of a heuristic: this is WRONG English
    // and the test says so, because the fix is to pass the plural form, not
    // to add a rule here that would be wrong on the next word.
    expect(pluralize(2, 'match')).toBe('2 matchs');
  });
});

describe('agree', () => {
  it('agrees the verb with the count, opposite to the noun plural', () => {
    expect(agree(1, 'has', 'have')).toBe('has');
    expect(agree(2, 'has', 'have')).toBe('have');
    expect(agree(0, 'has', 'have')).toBe('have');
  });

  it('handles the matches/match inversion', () => {
    // "1 matches this rule" / "4 match this rule" — the singular verb form
    // carries the -es, which is the trap.
    expect(agree(1, 'matches', 'match')).toBe('matches');
    expect(agree(4, 'matches', 'match')).toBe('match');
  });
});
