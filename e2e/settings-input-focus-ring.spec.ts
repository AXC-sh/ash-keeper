import { expect, test } from '@playwright/test';

// HDD-TODO #241. Read-only: opens Settings panes, Tabs through them, saves nothing.
// Pane label -> minimum native inputs that must be seen with the ember ring.
const PANES: Array<[string, number]> = [
  ['Appearance', 3],   // font weight range, font size range, animations checkbox
  ['Firefly', 2],      // preferred currency, URL (+ token)
  ['Tasker export', 5],
  ['Network', 1],
];

for (const [pane, min] of PANES) {
  test(`${pane}: native inputs show the ember focus ring`, async ({ page }) => {
    await page.goto('/review');
    await page.getByTitle('Settings (Ctrl/Cmd+,)').click();
    await page.getByRole('button', { name: pane, exact: true }).click();
    const root = page.locator('.ak-settings-root input').first();
    await root.waitFor();

    const ember = await page.evaluate(() => {
      const d = document.createElement('div');
      d.style.color = getComputedStyle(document.documentElement).getPropertyValue('--color-ember').trim();
      document.body.appendChild(d);
      const v = getComputedStyle(d).color;
      d.remove();
      return v;
    });

    // Start focus inside the pane content, then Tab through it.
    await page.locator('.ak-settings-root input').first().focus();
    const seen = new Set<string>();
    const bad: string[] = [];
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press('Tab');
      const r = await page.evaluate(() => {
        const el = document.activeElement as HTMLInputElement | null;
        if (!el || el.tagName !== 'INPUT' || !el.closest('.ak-settings-root')) return null;
        if (el.matches('.ant-input, [role="combobox"]') || el.closest('.ant-picker')) return null;
        const cs = getComputedStyle(el);
        const id = `${el.type}|${el.id}|${el.placeholder}|${[...document.querySelectorAll(".ak-settings-root input")].indexOf(el)}`;
        return { id, type: el.type, outlineStyle: cs.outlineStyle, outlineColor: cs.outlineColor,
          outlineWidth: cs.outlineWidth, boxShadow: cs.boxShadow };
      });
      if (!r) continue;
      seen.add(r.id);
      const ok = (r.type === 'range' || r.type === 'checkbox')
        ? r.outlineStyle === 'solid' && r.outlineWidth === '2px' && r.outlineColor === ember
        : r.outlineStyle === 'none' && r.boxShadow === `${ember} 0px 0px 0px 2px inset`;
      if (!ok) bad.push(`${r.type}: ${r.outlineStyle} ${r.outlineColor} ${r.boxShadow}`);
    }
    expect(bad).toEqual([]);
    expect(seen.size).toBeGreaterThanOrEqual(min);
  });
}
