import { expect, test, type Locator, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { resolve } from 'node:path';
import { canvasSheetBounds } from './canvas-actions';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const packageSpec = '@local/manga-settings-test:1.2.3';
const packageFill = '#a34278';
const assetAccent = '#344566';
const preamble = '#set text(fill: rgb(read("/assets/accent.txt").trim()))';

function packageArchive() {
  return Buffer.from(
    zipSync({
      'manga-settings-test/typst.toml': strToU8(
        '[package]\nname = "manga-settings-test"\nversion = "1.2.3"\nentrypoint = "src/lib.typ"\n',
      ),
      'manga-settings-test/src/colors.typ': strToU8(`#let surface = rgb("${packageFill}")`),
      'manga-settings-test/src/lib.typ': strToU8(`
#import "@local/bubblefish-manga:0.1.0": layout as bundled, ruby, emphasis-dot, tcy, vert, turn
#import "colors.typ": surface
#let layout(body, vertical: true, width: 220pt, height: 220pt) = block(
  fill: surface, inset: 2pt,
  bundled(body, vertical: vertical, width: width - 4pt, height: height - 4pt),
)
`),
    }),
  );
}

async function settings(page: Page) {
  await expect(page.locator('.app-shell')).toHaveAttribute('data-ready', 'true', {
    timeout: 30_000,
  });
  await page.locator('.activity-bar').getByRole('button', { name: '设置', exact: true }).click();
  return page
    .getByRole('dialog', { name: '设置与外观', exact: true })
    .getByRole('group', { name: 'Typst 渲染器', exact: true });
}

async function expectCustomSvg(image: Locator) {
  await expect(image).toBeVisible({ timeout: 30_000 });
  const svg = await image.evaluate(async (element: HTMLImageElement) => {
    await element.decode();
    return (await (await fetch(element.currentSrc)).text()).toLowerCase();
  });
  expect(svg).toContain(packageFill);
  expect(svg).toContain(assetAccent);
}

test('imports a Typst package and asset, then uses the persisted profile on hover', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto('/');
  let profile = await settings(page);
  await profile.getByLabel('导入本地宏包 ZIP').setInputFiles({
    name: 'manga-settings-test.zip',
    mimeType: 'application/zip',
    buffer: packageArchive(),
  });
  await expect(profile.getByLabel('排版宏包')).toHaveValue(packageSpec);
  await profile.getByLabel('导入其他 Typst 资源').setInputFiles({
    name: 'accent.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(assetAccent),
  });
  await expect(profile.getByText('/assets/accent.txt', { exact: true })).toBeVisible();
  await profile.getByLabel('Typst 前置代码').fill(preamble);
  await profile.getByRole('button', { name: '验证并应用' }).click();
  const feedback = profile.getByRole('status').or(profile.getByRole('alert'));
  await expect(feedback).toBeVisible({ timeout: 30_000 });
  expect(await feedback.textContent()).toBe('已应用 Typst 设置');
  await expectCustomSvg(profile.getByRole('img', { name: 'Typst 横排样张' }));
  await expectCustomSvg(profile.getByRole('img', { name: 'Typst 纵排样张' }));

  await page.reload();
  profile = await settings(page);
  await expect(profile.getByLabel('排版宏包')).toHaveValue(packageSpec);
  await expect(profile.getByLabel('Typst 前置代码')).toHaveValue(preamble);
  await expect(profile.getByText('/assets/accent.txt', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.keyboard.press(`${mod}+Alt+n`);
  const create = page.getByRole('dialog', { name: '新建项目', exact: true });
  await create.getByLabel('项目名称', { exact: true }).fill('Typst 设置回归');
  await create
    .getByLabel('选择图片', { exact: true })
    .setInputFiles(resolve('tests/fixtures/images/page-1.png'));
  await create.getByRole('button', { name: '创建项目', exact: true }).click();
  await expect(create).not.toBeVisible();
  const sheet = await canvasSheetBounds(page);
  await page.mouse.click(sheet.x + sheet.width / 2, sheet.y + sheet.height / 2);
  await page.getByRole('textbox', { name: '翻译内容' }).fill('预览译文');
  await page
    .getByRole('application', { name: '图片标注画布' })
    .getByRole('button', { name: '标记 1', exact: true })
    .hover();
  await expectCustomSvg(page.getByRole('tooltip', { name: '译文预览' }).getByRole('img'));
});
