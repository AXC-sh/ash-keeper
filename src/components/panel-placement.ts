// HDD-TODO #188 — the desktop account-picker panel's above/below decision,
// pulled out of FireflyAccountSelect.tsx so it can be asserted without a
// browser. See the long comment above that file's <Popover> for why this
// decision is ours to make at all rather than antd's autoAdjustOverflow's.
//
// Fact, not preference: the result depends only on the trigger's viewport
// rect and the panel's own measured height — never on the placement
// currently in effect — which is what makes it impossible to oscillate.
// Flipping the panel doesn't change its height, so re-running this with the
// same inputs always returns the same answer.
export interface PanelPlacementInput {
  /** Trigger's viewport-relative top edge (getBoundingClientRect().top). */
  triggerTop: number;
  /** Trigger's viewport-relative bottom edge. */
  triggerBottom: number;
  /** Panel's measured outer height, including any gap/border slack. */
  panelHeight: number;
  /** window.innerHeight — matches the region antd's own align math uses. */
  viewportHeight: number;
}

export function choosePanelPlacement(
  { triggerTop, triggerBottom, panelHeight, viewportHeight }: PanelPlacementInput,
): 'bottomLeft' | 'topLeft' {
  const roomBelow = viewportHeight - triggerBottom;
  const roomAbove = triggerTop;
  // Prefer below. Go above only when the panel genuinely doesn't fit below
  // and there is more room above — so when it fits neither way (a short
  // viewport), it still lands on the side that shows the most of it.
  if (roomBelow >= panelHeight || roomBelow >= roomAbove) return 'bottomLeft';
  return 'topLeft';
}
