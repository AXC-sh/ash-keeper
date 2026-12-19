import { expect, test, type Locator, type Page } from '@playwright/test';

// HDD-TODO #242. Read-only: Tabs onto antd text inputs, saves nothing.

// #T1: antd fades the ring in (box-shadow `none` -> the ring, 0.2 s ease). Slowed 4x so a read that
// doesn't wait for that transition to end fails every run, not only under load.
test.beforeEach(async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.25 });
});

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

// The field's ring once its box's own transitions have ended (#T1: a fixed 400 ms sleep read it mid-fade under load).
function settledRing(field: Locator) {
  return field.evaluate(async (el) => {
    const box = (el.closest('.ant-input-affix-wrapper, .ant-input-number') ?? el) as HTMLElement;
    await Promise.all(box.getAnimations().map((a) => a.finished.catch(() => {})));
    const cs = getComputedStyle(box);
    return { boxShadow: cs.boxShadow, borderColor: cs.borderColor };
  });
}

// Tab until the focused element matches `sel`, return its settled ring.
async function tabToRing(page: Page, sel: string, max = 80) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate((s) => !!document.activeElement?.matches(s), sel)) return settledRing(page.locator(':focus'));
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
  await expect(input).toBeFocused();
  const ember = await emberRgb(page);
  const r = await settledRing(input);
  expect(r.boxShadow).toBe(`${ember} 0px 0px 0px 2px inset`);
  expect(r.borderColor).toBe(ember);
});
