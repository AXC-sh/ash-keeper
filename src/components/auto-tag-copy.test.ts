import { describe, it, expect } from 'vitest';
import { autoTagPreviewText, type AutoTagApplyResult } from './settings-styles.js';

// pins the Auto tag retro-apply strip's exact sentences against
// the REAL autoTagPreviewText, not a reimplementation of it: a test that
// rebuilds the composition locally passes happily while the shipped string
// drifts, which is the same "looks right, isn't" failure this whole file
// exists because of.
//
// The bug being regressed: a local naive-plural helper rendered
// "4 matchs this rule" live in front of QA, and "1 message already have a
// value" for a skipped count of 1. Both went unnoticed because the counts a
// developer happens to try are usually plural.

function result(over: Partial<AutoTagApplyResult> = {}): AutoTagApplyResult {
  return {
    dryRun: true,
    scanned: 21,
    matched: 0,
    categoriesSet: 0,
    tagsSet: 0,
    skippedAlreadySet: 0,
    changedIds: [],
    failed: [],
    ...over,
  };
}

describe('autoTagPreviewText — nothing matched', () => {
  it('reads correctly in the plural', () => {
    expect(autoTagPreviewText(result({ scanned: 21 }), 'this rule'))
      .toBe('Checked 21 pending messages — none match this rule.');
  });

  it('reads correctly when exactly one message was scanned', () => {
    expect(autoTagPreviewText(result({ scanned: 1 }), 'any rule'))
      .toBe('Checked 1 pending message — none match any rule.');
  });
});

describe('autoTagPreviewText — matched but nothing to change', () => {
  it('agrees the verb in the plural (was "4 matchs this rule")', () => {
    expect(autoTagPreviewText(result({ scanned: 21, matched: 4 }), 'this rule'))
      .toBe('Checked 21 pending messages — 4 match this rule, '
        + 'but all of them already have a value. Nothing to change.');
  });

  it('agrees both verbs in the singular', () => {
    expect(autoTagPreviewText(result({ scanned: 21, matched: 1 }), 'this rule'))
      .toBe('Checked 21 pending messages — 1 matches this rule, '
        + 'but it already has a value. Nothing to change.');
  });
});

describe('autoTagPreviewText — work to do', () => {
  it('omits the skipped clause entirely when nothing was skipped', () => {
    expect(autoTagPreviewText(
      result({ scanned: 21, matched: 2, categoriesSet: 1, tagsSet: 1 }), 'any rule',
    )).toBe('Checked 21 pending messages. Will set a category on 1 and tags on 1.');
  });

  it('renders the plural skipped clause QA measured', () => {
    expect(autoTagPreviewText(
      result({ scanned: 21, matched: 6, categoriesSet: 1, tagsSet: 1, skippedAlreadySet: 4 }),
      'any rule',
    )).toBe('Checked 21 pending messages. Will set a category on 1 and tags on 1. '
      + '4 messages already have a value and will be left alone.');
  });

  it('agrees the skipped clause verb at 1 (was "1 message already have")', () => {
    expect(autoTagPreviewText(
      result({ scanned: 21, matched: 3, categoriesSet: 2, tagsSet: 0, skippedAlreadySet: 1 }),
      'any rule',
    )).toBe('Checked 21 pending messages. Will set a category on 2 and tags on 0. '
      + '1 message already has a value and will be left alone.');
  });
});
