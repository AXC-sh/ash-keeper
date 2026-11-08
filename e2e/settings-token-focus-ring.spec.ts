import { expect, test } from '@playwright/test';

// Read-only: opens Settings, focuses the token input, saves nothing.
test('Firefly token input shows the inset ember focus ring', async ({ page }) => {
  await page.goto('/review');
  await page.getByTitle('Settings (Ctrl/Cmd+,)').click();
  await page.getByRole('button', { name: 'Firefly', exact: true }).click();

  const input = page.locator('#ak-firefly-token-focus-target');
  await input.waitFor();
  // Keyboard focus so :focus-visible matches.
  await page.keyboard.press('Tab');
  while (!(await input.evaluate(el => el === document.activeElement))) {
    await page.keyboard.press('Tab');
  }

  const ember = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--color-ember').trim());
  const rgb = await page.evaluate((c) => {
    const d = document.createElement('div');
    d.style.color = c;
    document.body.appendChild(d);
    const v = getComputedStyle(d).color;
    d.remove();
    return v;
  }, ember);

  const s = await input.evaluate(el => {
    const cs = getComputedStyle(el);
    return { outlineStyle: cs.outlineStyle, boxShadow: cs.boxShadow };
  });
  expect(s.outlineStyle).toBe('none');
  expect(s.boxShadow).toBe(`${rgb} 0px 0px 0px 2px inset`);
});
