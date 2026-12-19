import { expect, test, type Page } from '@playwright/test';
import { openSettings } from './settings-actions';

async function ready(page: Page) {
  await page.goto('/');
  await expect(page.locator('.app-shell')).toHaveAttribute('data-ready', 'true', {
    timeout: 30_000,
  });
}

test('changing preview background settings takes effect without applying a Typst profile', async ({
  page,
}) => {
  await ready(page);
  let dialog = await openSettings(page, '编辑');
  let background = dialog.getByLabel('预览默认背景色');
  let detectBackground = dialog.getByRole('checkbox', { name: '自动识别矩形背景色' });
  await expect(background).toHaveValue('#ffffff');
  await expect(detectBackground).toBeChecked();
  await background.fill('#a8c5b9');
  await detectBackground.uncheck();
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('bubblefish.editor') ?? '{}')))
    .toMatchObject({
      markerPreviewBackground: '#a8c5b9',
      markerPreviewAutoBackground: false,
    });

  await page.reload();
  await expect(page.locator('.app-shell')).toHaveAttribute('data-ready', 'true');
  dialog = await openSettings(page, '编辑');
  background = dialog.getByLabel('预览默认背景色');
  detectBackground = dialog.getByRole('checkbox', { name: '自动识别矩形背景色' });
  await expect(background).toHaveValue('#a8c5b9');
  await expect(detectBackground).not.toBeChecked();
});

test('the settings tabs support keyboard navigation and preserve the unsubmitted Typst draft', async ({
  page,
}) => {
  await ready(page);
  const dialog = await openSettings(page);
  const tablist = dialog.getByRole('tablist');
  const tab = (name: string) => tablist.getByRole('tab', { name, exact: true });
  const panel = (name: string) => dialog.getByRole('tabpanel', { name, exact: true });
  await expect(tablist).toHaveAttribute('aria-orientation', 'vertical');
  await expect(tablist.getByRole('tab')).toHaveText(['外观', '编辑', '插件', '更新']);
  await expect(tab('外观')).toBeFocused();
  await expect(tab('外观')).toHaveAttribute('aria-selected', 'true');
  await expect(panel('外观')).toBeVisible();
  await expect(dialog.getByRole('tabpanel')).toHaveCount(1);

  await page.keyboard.press('ArrowUp');
  await expect(tab('更新')).toBeFocused();
  const releases = panel('更新').getByRole('link', { name: '查看发布记录' });
  await expect(releases).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(panel('更新')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(releases).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: '关闭弹窗' })).toBeFocused();

  await tab('更新').focus();
  await page.keyboard.press('Home');
  await expect(tab('外观')).toBeFocused();
  await page.keyboard.press('End');
  await expect(tab('更新')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(tab('外观')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(tab('编辑')).toBeFocused();
  const preamble = panel('编辑').getByRole('textbox', { name: 'Typst 前置代码' });
  await preamble.fill('#set text(size: 13pt)');
  await tab('插件').click();
  await expect(panel('插件').getByLabel('安装插件包')).toBeVisible();
  await expect(preamble).toBeHidden();
  await expect(dialog.getByRole('tabpanel')).toHaveCount(1);
  await tab('编辑').click();
  await expect(preamble).toHaveValue('#set text(size: 13pt)');

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.locator('.activity-bar').getByRole('button', { name: '设置' })).toBeFocused();
  await openSettings(page);
  await expect(tab('外观')).toBeFocused();
  await expect(panel('外观')).toBeVisible();
});

test('the settings dialog stays within small viewports and scrolls only the right pane', async ({
  page,
}) => {
  await ready(page);
  const dialog = await openSettings(page, '编辑');
  const desktop = (await dialog.boundingBox())!;
  expect(desktop.width).toBeGreaterThan(800);
  expect(desktop.height).toBeGreaterThan(560);

  const tablist = dialog.getByRole('tablist');
  const panel = dialog.getByRole('tabpanel', { name: '编辑' });
  const close = dialog.getByRole('button', { name: '关闭弹窗' });
  for (const viewport of [
    { width: 800, height: 560 },
    { width: 420, height: 380 },
  ]) {
    await page.setViewportSize(viewport);
    const frame = (await dialog.boundingBox())!;
    expect(frame.x).toBeGreaterThanOrEqual(0);
    expect(frame.x + frame.width).toBeLessThanOrEqual(viewport.width);
    expect(frame.y).toBeGreaterThanOrEqual(0);
    expect(frame.y + frame.height).toBeLessThanOrEqual(viewport.height);
    const rail = (await tablist.boundingBox())!;
    const content = (await panel.boundingBox())!;
    expect(rail.x + rail.width).toBeLessThanOrEqual(content.x);
    expect(
      await panel.evaluate((element) => element.scrollWidth - element.clientWidth),
    ).toBeLessThanOrEqual(1);
  }

  const tablistBefore = await tablist.boundingBox();
  const closeBefore = await close.boundingBox();
  await panel.getByRole('button', { name: '验证并应用' }).scrollIntoViewIfNeeded();
  expect(await panel.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await tablist.boundingBox()).toEqual(tablistBefore);
  expect(await close.boundingBox()).toEqual(closeBefore);
  await close.click();
  await expect(dialog).toBeHidden();
});
