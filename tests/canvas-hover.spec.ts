import { expect, test, type Locator, type Page } from '@playwright/test';
import { canvasSheetBounds } from './canvas-actions';
import { resolve } from 'node:path';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const canvas = (page: Page) => page.getByRole('application', { name: '图片标注画布' });
const marker = (page: Page) => canvas(page).getByRole('button', { name: '标记 1', exact: true });
const item = (page: Page) => page.getByRole('button', { name: '翻译项 1', exact: true });
const editor = (page: Page) => page.getByRole('textbox', { name: '翻译内容' });
const tooltip = (page: Page) => page.getByRole('tooltip', { name: '译文预览' });
const previewImage = (page: Page) => tooltip(page).getByRole('img');
type Box = { x: number; y: number; width: number; height: number };
type PinFrame = {
  boxes: Box[];
  tip: { x: number; y: number };
  anchor: { x: number; y: number };
};

async function bounds(locator: Locator) {
  return (await locator.boundingBox())!;
}

async function project(page: Page, x = 0.3473, y = 0.4187) {
  await page.goto('/');
  await expect(page.locator('.app-shell')).toHaveAttribute('data-ready', 'true', {
    timeout: 30_000,
  });
  await page.keyboard.press(`${mod}+Alt+n`);
  const dialog = page.getByRole('dialog', { name: '新建项目', exact: true });
  await dialog.getByRole('textbox', { name: '项目名称', exact: true }).fill('悬浮显示回归');
  await dialog
    .getByLabel('选择图片', { exact: true })
    .setInputFiles(resolve('tests/fixtures/images/page-1.png'));
  await dialog.getByRole('button', { name: '创建项目', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  const image = await canvasSheetBounds(page);
  await page.mouse.click(image.x + image.width * x, image.y + image.height * y);
  await expect(marker(page)).toBeVisible();
  await expect(page.locator('.editor-heading strong')).toHaveText('#1');
}

async function emptyHover(page: Page) {
  const area = await bounds(canvas(page));
  await page.mouse.move(area.x + 5, area.y + 5);
}

async function previewLayout(page: Page) {
  return tooltip(page).evaluate((element) => {
    const content = element.querySelector<HTMLElement>('.marker-tooltip-content')!;
    const outer = element.getBoundingClientRect();
    const inner = content.getBoundingClientRect();
    const viewport = element.closest('.canvas-viewport')!.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      clipped: Math.max(
        outer.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft) - inner.left,
        inner.right -
          outer.right +
          parseFloat(style.borderRightWidth) +
          parseFloat(style.paddingRight),
        outer.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop) - inner.top,
        inner.bottom -
          outer.bottom +
          parseFloat(style.borderBottomWidth) +
          parseFloat(style.paddingBottom),
      ),
      overflow: Math.max(
        content.scrollWidth - content.clientWidth,
        content.scrollHeight - content.clientHeight,
      ),
      outside: Math.max(
        viewport.left + 8 - outer.left,
        outer.right - viewport.right + 8,
        viewport.top + 8 - outer.top,
        outer.bottom - viewport.bottom + 8,
      ),
      excessSize: Math.max(
        outer.width - Math.min(320, viewport.width - 16),
        outer.height - Math.min(320, viewport.height - 16),
      ),
    };
  });
}

async function renderedSvg(page: Page) {
  const image = previewImage(page);
  await expect(image).toBeVisible({ timeout: 25_000 });
  return image.evaluate(async (element: HTMLImageElement) => {
    await element.decode();
    const response = await fetch(element.currentSrc);
    const source = await response.text();
    const svg = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement;
    const dimensions = svg.getAttribute('viewBox')?.split(/\s+/).map(Number) ?? [];
    return {
      type: response.headers.get('Content-Type'),
      tag: svg.localName,
      width: dimensions[2],
      height: dimensions[3],
      paths: svg.querySelectorAll('path').length,
      glyphs: svg.querySelectorAll('use').length,
      displayedWidth: element.getBoundingClientRect().width,
      displayedHeight: element.getBoundingClientRect().height,
    };
  });
}

async function previewInk(page: Page) {
  const image = previewImage(page);
  await expect(image).toBeVisible({ timeout: 25_000 });
  return image.evaluate(async (element: HTMLImageElement) => {
    await element.decode();
    const bitmap = document.createElement('canvas');
    bitmap.width = element.naturalWidth * 4;
    bitmap.height = element.naturalHeight * 4;
    const context = bitmap.getContext('2d')!;
    context.drawImage(element, 0, 0, bitmap.width, bitmap.height);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    const bands: {
      left: number;
      right: number;
      top: number;
      bottom: number;
      topCenter: number;
      bottomCenter: number;
    }[] = [];
    for (let y = 0; y < bitmap.height; y++) {
      let left = bitmap.width;
      let right = -1;
      for (let x = 0; x < bitmap.width; x++) {
        if (data[(y * bitmap.width + x) * 4 + 3] <= 127) continue;
        left = Math.min(left, x);
        right = x;
      }
      if (right < 0) continue;
      const center = (left + right + 1) / 2;
      const previous = bands.at(-1);
      if (previous && previous.bottom === y - 1) {
        previous.left = Math.min(previous.left, left);
        previous.right = Math.max(previous.right, right);
        previous.bottom = y;
        previous.bottomCenter = center;
      } else {
        bands.push({ left, right, top: y, bottom: y, topCenter: center, bottomCenter: center });
      }
    }
    return { width: bitmap.width, bands };
  });
}

async function pinFrames(page: Page, count = 10): Promise<PinFrame[]> {
  return marker(page).evaluate(async (element, count) => {
    const svg = element.querySelector<SVGSVGElement>('svg.point-pin')!;
    const number = element.querySelector('.marker-number')!;
    const range = document.createRange();
    range.selectNodeContents(number);
    const box = (rect: DOMRect): Box => ({
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    });
    const frames: PinFrame[] = [];
    for (let n = 0; n < count; n++) {
      await new Promise(requestAnimationFrame);
      const tip = new DOMPoint(12, 32).matrixTransform(svg.getScreenCTM()!);
      const sheet = element.closest('.canvas-sheet')!.getBoundingClientRect();
      const style = (element as HTMLElement).style;
      frames.push({
        boxes: [element, svg, number]
          .map((node) => box(node.getBoundingClientRect()))
          .concat(box(range.getBoundingClientRect())),
        tip: { x: tip.x, y: tip.y },
        anchor: {
          x: sheet.x + (sheet.width * parseFloat(style.left)) / 100,
          y: sheet.y + (sheet.height * parseFloat(style.top)) / 100,
        },
      });
    }
    return frames;
  }, count);
}

function stableFrames(frames: PinFrame[], baseline: PinFrame) {
  for (const frame of frames) {
    for (const [index, box] of frame.boxes.entries())
      for (const field of ['x', 'y', 'width', 'height'] as const)
        expect(
          Math.abs(box[field] - baseline.boxes[index][field]),
          `pin part ${index} ${field}`,
        ).toBeLessThanOrEqual(0.1);
    for (const axis of ['x', 'y'] as const) {
      expect(
        Math.abs(frame.tip[axis] - baseline.tip[axis]),
        `pin tip ${axis} stays still`,
      ).toBeLessThanOrEqual(0.1);
      expect(
        Math.abs(frame.tip[axis] - frame.anchor[axis]),
        `pin tip ${axis} follows image coordinate`,
      ).toBeLessThanOrEqual(1);
    }
  }
}

async function pan(page: Page) {
  const area = await bounds(canvas(page));
  await page.keyboard.down(mod);
  try {
    await page.mouse.move(area.x + 8, area.y + 8);
    await page.mouse.down();
    await page.mouse.move(area.x + 25.375, area.y + 31.625, { steps: 3 });
    await page.mouse.up();
  } finally {
    await page.keyboard.up(mod);
  }
}

test('short rich-text previews render decoded Typst SVG in both writing directions', async ({
  page,
}) => {
  await project(page);
  await editor(page).fill('加粗的第一列\n第二列译文');
  await editor(page).press(`${mod}+a`);
  await page.getByRole('button', { name: '加粗', exact: true }).click();
  for (const horizontal of [false, true]) {
    await page.getByRole('checkbox', { name: '横排', exact: true }).setChecked(horizontal);
    await marker(page).hover();
    await expect(tooltip(page)).toBeVisible();
    const svg = await renderedSvg(page);
    await expect(previewImage(page)).toHaveAttribute('alt', '加粗的第一列\n第二列译文');
    expect(svg.type).toBe('image/svg+xml');
    expect(svg.tag).toBe('svg');
    expect(svg.paths).toBeGreaterThan(1);
    expect(svg.glyphs).toBeGreaterThanOrEqual(10);
    expect(svg.displayedWidth).toBeCloseTo(svg.width * (4 / 3), 0);
    expect(svg.displayedHeight).toBeCloseTo(svg.height * (4 / 3), 0);
    expect(horizontal ? svg.width / svg.height : svg.height / svg.width).toBeGreaterThan(1.4);
    await expect.poll(async () => (await previewLayout(page)).clipped).toBeLessThanOrEqual(1);
    expect((await previewLayout(page)).overflow).toBeLessThanOrEqual(1);
    await expect(tooltip(page).locator('.marker-tooltip-ellipsis')).toHaveCount(0);
    await expect(tooltip(page)).toHaveCSS('pointer-events', 'none');
    await emptyHover(page);
    await expect(tooltip(page)).toHaveCount(0);
  }
});

test('mixed literal wave marks join into a horizontal Typst curve', async ({ page }) => {
  await project(page);
  const text = '~～〜';
  await editor(page).fill(text);
  await page.getByRole('checkbox', { name: '横排', exact: true }).check();
  await marker(page).hover();
  const image = previewImage(page);
  await expect(image).toHaveAttribute('alt', text, { timeout: 25_000 });
  const curve = await image.evaluate(async (element: HTMLImageElement) => {
    await element.decode();
    const response = await fetch(element.currentSrc);
    const parsed = new DOMParser().parseFromString(await response.text(), 'image/svg+xml');
    const svg = document.importNode(parsed.documentElement, true);
    svg.setAttribute('style', 'position: fixed; left: -10000px; top: 0');
    document.body.append(svg);
    try {
      const paths = Array.from(svg.querySelectorAll<SVGPathElement>('path[stroke][fill="none"]'));
      return {
        type: response.headers.get('Content-Type'),
        glyphs: svg.querySelectorAll('use').length,
        periods: paths.map((path) => {
          const transform = path.getCTM()!;
          const length = path.getTotalLength();
          const point = (fraction: number) =>
            path.getPointAtLength(length * fraction).matrixTransform(transform);
          const direction = (from: DOMPoint, to: DOMPoint) =>
            Math.atan2(to.y - from.y, to.x - from.x);
          // Typst emits an empty move before the first drawable point.
          const start = point(0.0001);
          const end = point(1);
          return {
            cubics: path.getAttribute('d')!.match(/c/gi)?.length ?? 0,
            start: { x: start.x, y: start.y },
            end: { x: end.x, y: end.y },
            startAngle: direction(start, point(0.01)),
            endAngle: direction(point(0.99), end),
            crest: point(0.25).y,
            trough: point(0.75).y,
          };
        }),
      };
    } finally {
      svg.remove();
    }
  });
  expect(curve.type).toBe('image/svg+xml');
  expect(curve.glyphs).toBe(0);
  expect(curve.periods).toHaveLength(3);
  for (const [index, period] of curve.periods.entries()) {
    expect(period.cubics).toBe(2);
    expect(period.end.x - period.start.x).toBeGreaterThan(4);
    expect(period.end.y).toBeCloseTo(period.start.y, 1);
    expect((period.crest - period.start.y) * (period.trough - period.start.y)).toBeLessThan(0);
    const next = curve.periods[index + 1];
    if (next) {
      expect(next.start.x).toBeCloseTo(period.end.x, 1);
      expect(next.start.y).toBeCloseTo(period.end.y, 1);
      expect(next.startAngle).toBeCloseTo(period.endAngle, 1);
    }
  }
});

test('long previews in both writing directions retain the content box and ellipsis at canvas edges', async ({
  page,
}) => {
  await project(page, 0.97, 0.97);
  await editor(page).fill('长译文用于检查边缘气泡不会超出画布。'.repeat(80));
  for (const horizontal of [false, true]) {
    await page.getByRole('checkbox', { name: '横排', exact: true }).setChecked(horizontal);
    await marker(page).hover();
    await expect(tooltip(page)).toBeVisible();
    const svg = await renderedSvg(page);
    expect(svg.paths).toBeGreaterThan(1);
    await expect(tooltip(page).locator('.marker-tooltip-ellipsis')).toBeVisible();
    await expect.poll(async () => (await previewLayout(page)).clipped).toBeLessThanOrEqual(1);
    const layout = await previewLayout(page);
    expect(layout.overflow).toBeLessThanOrEqual(1);
    expect(layout.excessSize).toBeLessThanOrEqual(1);
    expect(layout.outside).toBeLessThanOrEqual(1);
    await emptyHover(page);
    await expect(tooltip(page)).toHaveCount(0);
  }
});

test('vertical fullwidth punctuation centers its ink and ellipsis dots keep their spacing', async ({
  page,
}) => {
  await project(page);
  for (const punctuation of ['！', '？']) {
    await editor(page).fill(punctuation);
    await marker(page).hover();
    const { width, bands } = await previewInk(page);
    expect(bands.length).toBeGreaterThan(0);
    const left = Math.min(...bands.map((band) => band.left));
    const right = Math.max(...bands.map((band) => band.right));
    expect(Math.abs((left + right + 1) / 2 - width / 2), punctuation).toBeLessThanOrEqual(2);
    await emptyHover(page);
    await expect(tooltip(page)).toHaveCount(0);
  }

  await page.getByRole('button', { name: 'Typst 源码', exact: true }).click();
  await page.getByRole('textbox', { name: 'Typst 源码' }).fill('……#strong[…]#text(fill: red)[…]');
  await marker(page).hover();
  const { bands } = await previewInk(page);
  expect(bands).toHaveLength(12);
  const middleRows = bands.map(({ top, bottom }) => (top + bottom) / 2);
  const gaps = middleRows.slice(1).map((middle, index) => middle - middleRows[index]);
  expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(2);
});

test('the ideographic comma slopes down to the right in both preview directions', async ({
  page,
}) => {
  await project(page);
  await editor(page).fill('、');
  const horizontal = page.getByRole('checkbox', { name: '横排', exact: true });
  for (const isHorizontal of [false, true]) {
    await horizontal.setChecked(isHorizontal);
    await marker(page).hover();
    await expect(previewImage(page)).toHaveAttribute('alt', '、', { timeout: 25_000 });
    const { width, bands } = await previewInk(page);
    expect(bands).toHaveLength(1);
    const [ink] = bands;
    expect(ink.bottomCenter - ink.topCenter).toBeGreaterThan(2);
    if (!isHorizontal) {
      expect(Math.abs((ink.left + ink.right + 1) / 2 - width / 2)).toBeLessThanOrEqual(2);
    }
    await emptyHover(page);
    await expect(tooltip(page)).toHaveCount(0);
  }
});

test('invalid Typst produces a hover diagnostic and a valid edit restores the SVG', async ({
  page,
}) => {
  await project(page);
  await page.getByRole('button', { name: 'Typst 源码', exact: true }).click();
  const source = page.getByRole('textbox', { name: 'Typst 源码' });
  await source.fill('#undefined-dialogue');
  await marker(page).hover();
  await expect(tooltip(page).locator('.marker-tooltip-error')).toContainText('undefined-dialogue', {
    timeout: 25_000,
  });
  await expect(previewImage(page)).toHaveCount(0);
  await emptyHover(page);
  await expect(tooltip(page)).toHaveCount(0);

  await source.fill('#strong[修复译文]');
  await marker(page).hover();
  const svg = await renderedSvg(page);
  expect(svg.glyphs).toBeGreaterThanOrEqual(4);
  await expect(tooltip(page).locator('.marker-tooltip-error')).toHaveCount(0);
});

test('point artwork and number retain their image anchor through hover, list emphasis, selection, zoom and pan', async ({
  page,
}) => {
  await project(page);
  await editor(page).fill('稳定的悬浮预览');
  await page.getByRole('button', { name: '取消选择标记', exact: true }).click();
  for (const zoom of ['fit', 73, 137, 200] as const) {
    await test.step(`zoom ${zoom}`, async () => {
      await page.locator('.zoom-menu > summary').click();
      if (zoom === 'fit') {
        await page.getByRole('button', { name: '适合屏幕', exact: true }).click();
      } else {
        await page.getByRole('slider', { name: '缩放比例' }).fill(String(zoom));
        await page.locator('.zoom-menu > summary').click();
      }
      await page.getByRole('button', { name: '定位标记 1', exact: true }).click();
      await pan(page);
      await emptyHover(page);
      await expect(marker(page)).toHaveCSS('opacity', '0.5');
      const baseline = (await pinFrames(page, 1))[0];

      await marker(page).hover();
      stableFrames(await pinFrames(page), baseline);
      await expect(tooltip(page)).toBeVisible();
      await expect(page.getByRole('group', { name: '标记译文 1', exact: true })).toHaveClass(
        /hovered/,
      );
      await emptyHover(page);
      stableFrames(await pinFrames(page), baseline);
      await expect(marker(page)).toHaveCSS('opacity', '0.5');
      await expect(tooltip(page)).toHaveCount(0);

      await item(page).hover();
      stableFrames(await pinFrames(page), baseline);
      await expect(marker(page)).toHaveClass(/hovered/);
      await expect(marker(page)).toHaveCSS('opacity', '1');
      await expect(tooltip(page)).toHaveCount(0);
      await item(page).click();
      await emptyHover(page);
      stableFrames(await pinFrames(page), baseline);
      await expect(marker(page)).toHaveClass(/selected/);
      await expect(marker(page)).toHaveCSS('opacity', '1');
      await marker(page).hover();
      stableFrames(await pinFrames(page), baseline);
      await expect(tooltip(page)).toBeVisible();
      await emptyHover(page);
      stableFrames(await pinFrames(page), baseline);
      await expect(marker(page)).toHaveCSS('opacity', '1');
      await expect(tooltip(page)).toHaveCount(0);
      await item(page).click();
      await emptyHover(page);
      await expect(marker(page)).not.toHaveClass(/selected/);
    });
  }
});
