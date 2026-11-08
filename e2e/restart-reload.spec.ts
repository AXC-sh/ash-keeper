import { expect, test, type Page } from '@playwright/test';

test.setTimeout(60_000);

// #255. The real Restart is never pressed: POST and the boot-id polling are stubbed.
async function openRestart(page: Page) {
  await page.goto('/review');
  await page.getByTitle('Settings (Ctrl/Cmd+,)').click();
  await page.getByRole('button', { name: 'Network', exact: true }).click();
  await page.getByRole('button', { name: 'Restart Ashkeeper' }).scrollIntoViewIfNeeded();
}

// #263: wait out the confirm's zoom-in before clicking. Under load Chrome holds the animation at its
// first keyframe, Playwright sees a still button there, presses it, the zoom starts, and the release
// lands off the button: no click, no onOk.
async function confirmRestart(page: Page) {
  await page.getByRole('button', { name: 'Restart Ashkeeper' }).click();
  await expect(page.locator('.ant-modal-confirm')).toHaveCSS('opacity', '1');
  await page.getByRole('button', { name: 'Restart', exact: true }).click();
}

async function stub(page: Page, getReplies: Array<'A' | 'B' | 'down'>) {
  let i = 0;
  await page.route('**/api/system/restart', async (route) => {
    if (route.request().method() === 'POST') {
      return route.fulfill({ json: { restarting: true, boot: 'A' } });
    }
    const r = getReplies[Math.min(i++, getReplies.length - 1)];
    if (r === 'down') return route.abort('connectionrefused');
    return route.fulfill({ json: { boot: r } });
  });
}

test('spinner until the NEW process answers, then the page reloads', async ({ page }, info) => {
  await stub(page, ['A', 'down', 'down', 'B']);
  await openRestart(page);
  await page.evaluate(() => { (window as any).__marker = 1; });
  await confirmRestart(page);
  const btn = page.getByRole('button', { name: 'Restarting…' });
  await expect(btn).toBeDisabled();
  await expect(btn.locator('.anticon-loading')).toBeVisible();
  await page.screenshot({
    path: `/tmp/claude-1000/-proj-ash-keeper/918835e4-efca-43c1-9372-34b3ec298fa5/scratchpad/restart-spinner-${info.project.name}.png`,
  });
  // Still the old boot id after the first poll (1 s): no reload yet.
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => (window as any).__marker)).toBe(1);
  // #263: the reload this waits for destroys the context mid-evaluate; that counts as "not yet", not a failure.
  await expect.poll(() => page.evaluate(() => (window as any).__marker).catch(() => 'reloading'), { timeout: 15000 }).toBeUndefined();
});

test('60 s without a new process: spinner off, error line', async ({ page }) => {
  await stub(page, ['A']);
  await page.clock.install();
  await openRestart(page);
  await confirmRestart(page);
  await expect(page.getByRole('button', { name: 'Restarting…' })).toBeDisabled();
  await page.clock.runFor(62_000);
  await expect(page.getByText("The server didn't come back within 60 s — check the service, then reload.")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Restart Ashkeeper' })).toBeEnabled();
});
