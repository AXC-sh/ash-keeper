import { expect, test, type Page } from '@playwright/test';

// HDD-TODO #251. Weight slider: variable families step by 50 and 450 renders
// differently from 400; static families (Tajawal) keep their real stops only.
// Settings are localStorage-only; nothing hits the DB.
async function openAppearance(page: Page, family: string) {
  await page.addInitScript(() => localStorage.setItem('ashkeeper-font-weight', '400'));
  await page.goto('/review');
  await page.getByTitle('Settings (Ctrl/Cmd+,)').click();
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  const select = page.locator('.ak-settings-root select').filter({ has: page.locator(`option:text-is("${family}")`) }).first();
  await select.selectOption({ label: family });
  return page.getByTestId('font-weight-slider');
}

const setSlider = (page: Page, v: number) =>
  page.getByTestId('font-weight-slider').evaluate((el: HTMLInputElement, val) => {
    el.value = String(val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, v);

// Width of a sample string under the live root font-family + weight.
const sampleWidth = (page: Page) =>
  page.evaluate(async () => {
    const cs = getComputedStyle(document.body);
    await document.fonts.load(`${cs.fontWeight} 20px ${cs.fontFamily}`);
    const s = document.createElement('span');
    s.textContent = 'Wide sample string MMMWWW 0123456789';
    s.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font-size:20px;font-family:inherit;font-weight:' + cs.fontWeight;
    document.body.appendChild(s);
    const w = s.getBoundingClientRect().width;
    s.remove();
    return { w, weight: cs.fontWeight };
  });

test('variable family (Geist): range 100..900 step 50, 450 renders differently from 400', async ({ page }) => {
  const slider = await openAppearance(page, 'Geist');
  await expect(slider).toHaveAttribute('min', '100');
  await expect(slider).toHaveAttribute('max', '900');
  await expect(slider).toHaveAttribute('step', '50');
  await setSlider(page, 400);
  const at400 = await sampleWidth(page);
  await setSlider(page, 450);
  const at450 = await sampleWidth(page);
  expect(at450.weight).toBe('450');
  expect(at450.w).not.toBe(at400.w);
});

// Static families (Tajawal, Kawkab Mono) are Arabic-only options today and the
// weight slider is driven by the Latin font select, so that branch of
// FONT_WEIGHTS is not reachable from the UI and has no e2e test.

test('switching Geist 150 -> Cinzel clamps to Cinzel min (400) on the 50 grid', async ({ page }) => {
  await openAppearance(page, 'Geist');
  await setSlider(page, 150);
  expect((await sampleWidth(page)).weight).toBe('150');
  const select = page.locator('.ak-settings-root select').filter({ has: page.locator('option:text-is("Cinzel")') }).first();
  await select.selectOption({ label: 'Cinzel' });
  expect((await sampleWidth(page)).weight).toBe('400');
  await expect(page.getByTestId('font-weight-slider')).toHaveAttribute('min', '400');
});
