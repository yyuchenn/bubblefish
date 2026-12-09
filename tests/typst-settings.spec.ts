import { expect, test, type Locator, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { resolve } from 'node:path';
import { canvasSheetBounds } from './canvas-actions';
import { openSettings } from './settings-actions';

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
  return (await openSettings(page, '编辑')).getByRole('group', {
    name: 'Typst 渲染器',
    exact: true,
  });
}

async function chooseFile(page: Page, open: () => Promise<unknown>) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), open()]);
  return chooser;
}

function choosePackage(page: Page, profile: Locator) {
  return chooseFile(page, () =>
    profile.getByRole('combobox', { name: '排版宏包' }).selectOption({
      label: '导入本地宏包 ZIP…',
    }),
  );
}

function resourceList(profile: Locator) {
  return profile.locator('details').filter({ hasText: '已导入资源' });
}

async function expandResources(profile: Locator) {
  const resources = resourceList(profile);
  await expect(resources).toHaveJSProperty('open', false);
  await resources.locator('summary').click();
  await expect(resources).toHaveJSProperty('open', true);
  return resources;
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

async function expectFontPreview(resources: Locator) {
  await expect(resources.getByText('Noto Sans JP', { exact: true })).toBeVisible();
  const preview = resources.getByRole('img', { name: '字体预览 Noto Sans JP', exact: true });
  await expect(preview).toBeVisible();
  const sample = await preview.evaluate(async (element) => {
    const url = getComputedStyle(element).maskImage.match(/^url\("([^"]+)"\)$/)?.[1];
    if (!url) throw new Error('Expected a font preview SVG');
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const rowStride = canvas.width * 4;
    let inkRows = 0;
    for (let offset = 0; offset < pixels.length; offset += rowStride) {
      const row = pixels.subarray(offset, offset + rowStride);
      if (row.some((value, index) => index % 4 === 3 && value > 0)) inkRows++;
    }
    const svg = await (await fetch(url)).text();
    return {
      width: image.naturalWidth,
      height: image.naturalHeight,
      inkRows,
      glyph: new DOMParser()
        .parseFromString(svg, 'image/svg+xml')
        .querySelector('svg path[d]')
        ?.getAttribute('d'),
    };
  });
  expect(sample.width).toBeGreaterThan(0);
  expect(sample.height).toBeGreaterThan(15);
  expect(sample.inkRows).toBeGreaterThan(10);
  expect(sample.glyph).toBeTruthy();
}

test('imports a Typst package and asset, then uses the persisted profile on hover', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto('/');
  let profile = await settings(page);
  await (
    await choosePackage(page, profile)
  ).setFiles({
    name: 'manga-settings-test.zip',
    mimeType: 'application/zip',
    buffer: packageArchive(),
  });
  const packageSelect = profile.getByRole('combobox', { name: '排版宏包' });
  await expect(packageSelect).toHaveValue(packageSpec);

  await (await choosePackage(page, profile)).setFiles([]);
  await expect(packageSelect).toHaveValue(packageSpec);
  await (
    await choosePackage(page, profile)
  ).setFiles({
    name: 'missing-manifest.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(zipSync({ 'main.typ': strToU8('missing manifest') })),
  });
  await expect(profile.getByRole('alert')).toHaveText('宏包必须包含一个 typst.toml');
  await expect(packageSelect).toHaveValue(packageSpec);

  const importAsset = () =>
    profile.getByRole('button', { name: '导入其他资源', exact: true }).click();
  await (
    await chooseFile(page, importAsset)
  ).setFiles({
    name: 'accent.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(assetAccent),
  });
  const asset = profile.getByText('/assets/accent.txt', { exact: true });
  await expect(resourceList(profile).locator('summary')).toContainText('其他资源 1');
  await expect(asset).toBeHidden();
  await expandResources(profile);
  await expect(asset).toBeVisible();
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
  await expandResources(profile);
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

test('keeps import buttons side by side and previews the uploaded font in the resource list', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 420, height: 500 });
  await page.goto('/');
  let profile = await settings(page);
  const importFont = () => profile.getByRole('button', { name: '导入字体', exact: true });
  const importAssets = profile.getByRole('button', { name: '导入其他资源', exact: true });
  await expect(importFont()).toBeVisible();
  await expect(importAssets).toBeVisible();
  const fontButton = (await importFont().boundingBox())!;
  const assetButton = (await importAssets.boundingBox())!;
  expect(fontButton.y).toBe(assetButton.y);
  expect(fontButton.x + fontButton.width).toBeLessThanOrEqual(assetButton.x);
  expect(Math.abs(fontButton.width - assetButton.width)).toBeLessThanOrEqual(1);

  const fontName = 'NotoSansJP-VF.ttf';
  const fontFamily = profile.getByText('Noto Sans JP', { exact: true });
  await (
    await chooseFile(page, () => importFont().click())
  ).setFiles(resolve('public/typst-fonts', fontName));
  await expect(resourceList(profile).locator('summary')).toContainText('字体 1');
  await expect(fontFamily).toBeHidden();
  let resources = await expandResources(profile);
  await expectFontPreview(resources);
  const panel = page.getByRole('tabpanel', { name: '编辑', exact: true });
  expect(await panel.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(
    1,
  );
  await resources.locator('summary').click();
  await expect(fontFamily).toBeHidden();

  await profile.getByRole('button', { name: '验证并应用' }).click();
  await expect(profile.getByText('已应用 Typst 设置', { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await page.reload();
  profile = await settings(page);
  resources = await expandResources(profile);
  await expectFontPreview(resources);

  await (
    await chooseFile(page, () => importFont().click())
  ).setFiles({
    name: fontName,
    mimeType: 'font/ttf',
    buffer: Buffer.from('broken font'),
  });
  await expect(resources).toHaveJSProperty('open', true);
  await expect(resources.getByRole('img', { name: '字体预览 Noto Sans JP' })).toBeHidden();
  await expect(resources.getByText(/字体预览不可用/)).toBeVisible();
  await resources.getByRole('button', { name: `移除 fonts/${fontName}`, exact: true }).click();
  await expect(resources.getByText(fontName, { exact: false })).toBeHidden();
  await expect(resources.getByText(/字体预览不可用/)).toBeHidden();
});
