import { expect, test, type Page } from '@playwright/test';

// HDD-TODO #252. Arabic weight slider: drives --font-weight-arabic, applied only
// via .ak-sms-text. localStorage-only; nothing hits the DB.
const SHOTS = '/tmp/claude-1000/-proj-ash-keeper/918835e4-efca-43c1-9372-34b3ec298fa5/scratchpad';

async function openAppearance(page: Page, family: string) {
  await page.addInitScript(() => {
    localStorage.setItem('ashkeeper-font-weight-arabic', '400');
    localStorage.setItem('ashkeeper-font-weight', '400');
  });
  await page.goto('/review');
  await page.getByTitle('Settings (Ctrl/Cmd+,)').click();
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  const select = page.locator('.ak-settings-root select').filter({ has: page.locator(`option:text-is("${family}")`) }).first();
  await select.selectOption({ label: family });
  return page.getByTestId('arabic-font-weight-slider');
}

const setSlider = (page: Page, v: number) =>
  page.getByTestId('arabic-font-weight-slider').evaluate((el: HTMLInputElement, val) => {
    el.value = String(val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, v);

// Width + computed weight of a real .ak-sms-text element (probe appended to body).
const smsWidth = (page: Page) =>
  page.evaluate(async () => {
    const s = document.createElement('span');
    s.className = 'ak-sms-text';
    s.textContent = 'مرحبا بالعالم MMMWWW 0123456789 مرحبا بالعالم';
    s.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;white-space:nowrap;font-size:160px';
    document.body.appendChild(s);
    const cs = getComputedStyle(s);
    await document.fonts.load(`${cs.fontWeight} 160px ${cs.fontFamily}`, s.textContent!);
    const r = { w: s.getBoundingClientRect().width, weight: cs.fontWeight };
    s.remove();
    return r;
  });

test('Cairo: range 200..1000 step 50, 450 renders differently from 400, app-wide weight untouched', async ({ page }) => {
  const slider = await openAppearance(page, 'Cairo');
  await expect(slider).toHaveAttribute('min', '200');
  await expect(slider).toHaveAttribute('max', '1000');
  await expect(slider).toHaveAttribute('step', '50');
  await setSlider(page, 400);
  const at400 = await smsWidth(page);
  await setSlider(page, 450);
  const at450 = await smsWidth(page);
  expect(at450.weight).toBe('450');
  expect(at450.w).not.toBe(at400.w);
  expect(await page.evaluate(() => getComputedStyle(document.body).fontWeight)).toBe('400');
});

test('Tajawal: slider offers only the real stops', async ({ page }) => {
  const slider = await openAppearance(page, 'Tajawal');
  const stops = [200, 300, 400, 500, 700, 800, 900];
  await expect(slider).toHaveAttribute('min', '0');
  await expect(slider).toHaveAttribute('max', String(stops.length - 1));
  await expect(slider).toHaveAttribute('step', '1');
  for (let i = 0; i < stops.length; i++) {
    await setSlider(page, i);
    expect((await smsWidth(page)).weight).toBe(String(stops[i]));
  }
});

test('switching Cairo 250 -> Tajawal snaps to a real stop', async ({ page }) => {
  await openAppearance(page, 'Cairo');
  await setSlider(page, 250);
  expect((await smsWidth(page)).weight).toBe('250');
  const select = page.locator('.ak-settings-root select').filter({ has: page.locator('option:text-is("Tajawal")') }).first();
  await select.selectOption({ label: 'Tajawal' });
  expect(['200', '300']).toContain((await smsWidth(page)).weight);
});

test('screenshots min/default/max', async ({ page }, info) => {
  await openAppearance(page, 'Cairo');
  for (const [name, v] of [['min', 200], ['default', 400], ['max', 1000]] as const) {
    await setSlider(page, v);
    await page.screenshot({ path: `${SHOTS}/arabic-weight-${info.project.name}-${name}.png` });
  }
});
