import { describe, it, expect } from 'vitest';
import { choosePanelPlacement } from './panel-placement.js';

describe('choosePanelPlacement', () => {
  it('opens below when the panel fits below the trigger', () => {
    expect(choosePanelPlacement({
      triggerTop: 100, triggerBottom: 132, panelHeight: 410, viewportHeight: 900,
    })).toBe('bottomLeft');
  });

  it('opens above when the panel does not fit below but fits above', () => {
    expect(choosePanelPlacement({
      triggerTop: 600, triggerBottom: 632, panelHeight: 410, viewportHeight: 900,
    })).toBe('topLeft');
  });

  // HDD-TODO #234's actual symptom: a long list flips the panel above, then
  // a search narrows it. The same trigger position must now resolve back to
  // bottomLeft purely from the smaller measured height.
  it('returns below again once the filtered list shrinks the panel', () => {
    const trigger = { triggerTop: 600, triggerBottom: 632, viewportHeight: 900 };
    expect(choosePanelPlacement({ ...trigger, panelHeight: 410 })).toBe('topLeft');
    expect(choosePanelPlacement({ ...trigger, panelHeight: 180 })).toBe('bottomLeft');
  });

  it('picks the roomier side when the panel fits on neither', () => {
    // 220px above, 160px below — neither holds a 410px panel.
    expect(choosePanelPlacement({
      triggerTop: 220, triggerBottom: 252, panelHeight: 410, viewportHeight: 412,
    })).toBe('topLeft');
    // Mirror image: more room below than above.
    expect(choosePanelPlacement({
      triggerTop: 160, triggerBottom: 192, panelHeight: 410, viewportHeight: 412,
    })).toBe('bottomLeft');
  });

  it('is exactly-fits-inclusive rather than off by one', () => {
    expect(choosePanelPlacement({
      triggerTop: 500, triggerBottom: 500, panelHeight: 400, viewportHeight: 900,
    })).toBe('bottomLeft');
    expect(choosePanelPlacement({
      triggerTop: 500, triggerBottom: 501, panelHeight: 400, viewportHeight: 900,
    })).toBe('topLeft');
  });
});
