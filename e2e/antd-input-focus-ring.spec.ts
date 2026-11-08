import { expect, test, type Page } from '@playwright/test';

// HDD-TODO #242. Read-only: Tabs onto antd text inputs, saves nothing.
async function emberRgb(page: Page) {
  return page.evaluate(() => {
    const d = document.createElement('div');
    d.style.color = getComputedStyle(document.documentElement).getPropertyValue('--color-ember').trim();
    document.body.appendChild(d);
    const v = getComputedStyle(d).color;
    d.remove();
    return v;
  });
}

// Tab until the focused element matches `sel`, wait out antd's box-shadow transition, return its ring.
async function tabToRing(page: Page, sel: string, max = 80) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate((s) => !!document.activeElement?.matches(s), sel)) {
      await page.waitForTimeout(400);
      return page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const box = (el.closest('.ant-input-affix-wrapper, .ant-input-number') ?? el) as HTMLElement;
        const cs = getComputedStyle(box);
        return { boxShadow: cs.boxShadow, borderColor: cs.borderColor };
      });
    }
  }
  throw new Error(`no element matching ${sel} reached by Tab`);
}

test('Settings: antd Input shows the opaque inset ember ring', async ({ page }) => {
  await page.goto('/review');
  await page.getByTitle('Settings (Ctrl/Cmd+,)').click();
  await page.getByRole('button', { name: 'Manual Transaction Templates', exact: true }).click();
  await page.locator('.ak-settings-root .ant-input').first().waitFor();
  await page.locator('.ak-settings-root .ant-input').first().evaluate((el) => (el as HTMLElement).blur());
  const ember = await emberRgb(page);
  const r = await tabToRing(page, '.ak-settings-root .ant-input');
  expect(r.boxShadow).toBe(`${ember} 0px 0px 0px 2px inset`);
  expect(r.borderColor).toBe(ember);
});

test('Main page: Search palette (affix-wrapper Input) shows the opaque inset ember ring', async ({ page }) => {
  await page.goto('/review');
  await page.getByTitle('Search (Ctrl/Cmd+K)').click();
  const input = page.getByPlaceholder(/SMS body, merchant/);
  await input.waitFor();
  await page.waitForTimeout(1200);
  const ember = await emberRgb(page);
  const r = await input.evaluate((el) => {
    const cs = getComputedStyle(el.closest('.ant-input-affix-wrapper') as HTMLElement);
    return { boxShadow: cs.boxShadow, borderColor: cs.borderColor };
  });
  expect(r.boxShadow).toBe(`${ember} 0px 0px 0px 2px inset`);
  expect(r.borderColor).toBe(ember);
});
