import { expect, test, type Locator, type Page } from '@playwright/test';
import { canvasSheetBounds } from './canvas-actions';
import { openSettings } from './settings-actions';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const canvas = (page: Page) => page.getByRole('application', { name: '图片标注画布' });
const mode = (page: Page) => page.getByRole('combobox', { name: '标记查看模式', exact: true });
const editor = (page: Page) => page.getByRole('textbox', { name: '翻译内容' });
const row = (page: Page, number: number) =>
  page.getByRole('button', { name: `翻译项 ${number}`, exact: true });
const heading = (page: Page) => page.locator('.editor-heading strong');
const fills = (page: Page) => canvas(page).locator('.canvas-preview-fill');
const creationPulses = (page: Page) => canvas(page).locator('.canvas-marker-creation');
const translationImage = (page: Page, text: string) =>
  canvas(page).getByRole('img', { name: text, exact: true });
const markerImage = (page: Page, number: number) =>
  canvas(page)
    .getByRole('button', { name: `标记 ${number}`, exact: true })
    .locator('img');
type SheetBounds = Awaited<ReturnType<typeof canvasSheetBounds>>;
type RenderGate = { hold: string[]; replies: Map<string, () => void> };

async function createProject(page: Page, pages = 1) {
  await page.goto('/');
  await expect(page.locator('.app-shell')).toHaveAttribute('data-ready', 'true', {
    timeout: 30_000,
  });
  const base64 = await page.evaluate(() => {
    const bitmap = document.createElement('canvas');
    bitmap.width = 480;
    bitmap.height = 400;
    const context = bitmap.getContext('2d')!;
    context.fillStyle = '#d9edc4';
    context.fillRect(0, 0, 240, 400);
    context.fillStyle = '#183c54';
    context.fillRect(240, 0, 240, 400);
    context.fillStyle = '#141414';
    context.fillRect(76, 40, 18, 100);
    return bitmap.toDataURL().split(',')[1];
  });
  await page.keyboard.press(`${mod}+Alt+n`);
  const dialog = page.getByRole('dialog', { name: '新建项目', exact: true });
  await dialog.getByRole('textbox', { name: '项目名称', exact: true }).fill('标记查看');
  await dialog.getByLabel('选择图片', { exact: true }).setInputFiles(
    Array.from({ length: pages }, (_, index) => ({
      name: `markers-${index + 1}.png`,
      mimeType: 'image/png',
      buffer: Buffer.from(base64, 'base64'),
    })),
  );
  await dialog.getByRole('button', { name: '创建项目', exact: true }).click();
  await expect(dialog).toBeHidden();
  await canvasSheetBounds(page);
}

async function point(page: Page, x: number, y: number) {
  const sheet = await canvasSheetBounds(page);
  await page.mouse.click(sheet.x + sheet.width * x, sheet.y + sheet.height * y);
}

async function drag(page: Page, x: number, y: number, right: number, bottom: number) {
  const sheet = await canvasSheetBounds(page);
  await page.mouse.move(sheet.x + sheet.width * x, sheet.y + sheet.height * y);
  await page.mouse.down();
  await page.mouse.move(sheet.x + sheet.width * right, sheet.y + sheet.height * bottom, {
    steps: 6,
  });
  await page.mouse.up();
}

async function moveOnSheet(page: Page, sheet: SheetBounds, x: number, y: number) {
  await page.mouse.move(sheet.x + sheet.width * x, sheet.y + sheet.height * y);
}

async function holdMarkerAddReplies(page: Page) {
  await page.addInitScript(() => {
    // Let the original worker create the marker, but hold its reply to the UI.
    const replies: Array<() => void> = [];
    Object.assign(window, { markerAddReplies: replies });
    const NativeWorker = Worker;
    window.Worker = class extends NativeWorker {
      private adds = new Set<number>();

      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener(
          'message',
          (event: MessageEvent) => {
            if (!this.adds.delete(event.data?.id)) return;
            event.stopImmediatePropagation();
            replies.push(() =>
              this.dispatchEvent(new MessageEvent('message', { data: event.data })),
            );
          },
          { capture: true },
        );
      }

      postMessage(
        message: { id: number; method: string; args?: Array<{ command?: { type: string } }> },
        transfer?: Transferable[] | StructuredSerializeOptions,
      ) {
        if (message.method === 'dispatch' && message.args?.[0]?.command?.type === 'addMarker')
          this.adds.add(message.id);
        if (Array.isArray(transfer)) super.postMessage(message, transfer);
        else super.postMessage(message, transfer);
      }
    } as typeof Worker;
  });
}

async function holdTypstReplies(page: Page) {
  await page.addInitScript(() => {
    // Defer selected replies from the real Typst worker, including real compile errors.
    const gate: RenderGate = { hold: [], replies: new Map() };
    Object.assign(window, { markerRenderGate: gate });
    const NativeWorker = Worker;
    window.Worker = class extends NativeWorker {
      private pendingSnippet: string | undefined;
      private readonly isTypst: boolean;

      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.isTypst = String(url).includes('typst-worker');
        if (!this.isTypst) return;
        this.addEventListener(
          'message',
          (event: MessageEvent) => {
            const snippet = this.pendingSnippet;
            this.pendingSnippet = undefined;
            const index = snippet === undefined ? -1 : gate.hold.indexOf(snippet);
            if (snippet === undefined || index < 0) return;
            gate.hold.splice(index, 1);
            event.stopImmediatePropagation();
            gate.replies.set(snippet, () => {
              this.dispatchEvent(new MessageEvent('message', { data: event.data }));
            });
          },
          { capture: true },
        );
      }

      postMessage(message: unknown, transfer?: Transferable[] | StructuredSerializeOptions) {
        if (this.isTypst && message instanceof ArrayBuffer) {
          const size = new DataView(message).getUint32(0, true);
          const header = new TextDecoder().decode(new Uint8Array(message, 4, size));
          this.pendingSnippet = JSON.parse(header).snippet;
        }
        if (Array.isArray(transfer)) super.postMessage(message, transfer);
        else super.postMessage(message, transfer);
      }
    } as typeof Worker;
  });
}

async function decodedSource(image: Locator) {
  await expect(image).toBeVisible({ timeout: 25_000 });
  return image.evaluate(async (element: HTMLImageElement) => {
    await element.decode();
    return element.currentSrc;
  });
}

async function watchPreview(image: Locator) {
  const snapshot = await image.evaluateHandle((element) => {
    const src = element.getAttribute('src');
    let mutations = 0;
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'attributes' && record.target === element) mutations++;
        if (Array.from(record.removedNodes).some((node) => node.contains(element))) mutations++;
      }
    });
    observer.observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['src'],
    });
    return { element, src, observer, mutations: () => mutations };
  });
  return {
    async expectUnchanged() {
      expect(
        await snapshot.evaluate(({ element, src, mutations }) => ({
          connected: element.isConnected,
          sameSource: element.getAttribute('src') === src,
          mutations: mutations(),
        })),
      ).toEqual({ connected: true, sameSource: true, mutations: 0 });
      expect(
        await image.evaluate((element, previous) => element === previous.element, snapshot),
      ).toBe(true);
    },
    async dispose() {
      await snapshot.evaluate(({ observer }) => observer.disconnect());
      await snapshot.dispose();
    },
  };
}

async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).toBeTruthy();
  return box!;
}

async function expectCenter(locator: Locator, x: number, y: number) {
  await expect
    .poll(async () => {
      const box = await bounds(locator);
      return Math.max(Math.abs(box.x + box.width / 2 - x), Math.abs(box.y + box.height / 2 - y));
    })
    .toBeLessThan(2);
}

test('Typst previews render together and place independently colored text and rectangle layers', async ({
  page,
}) => {
  await createProject(page);
  await expect(mode(page)).toHaveValue('classic');
  await drag(page, 0.06, 0.1, 0.4, 0.35);
  await expect(heading(page)).toHaveText('#1');
  await editor(page).fill('气泡译文');
  await page.getByRole('checkbox', { name: '横排', exact: true }).check();
  await drag(page, 0.58, 0.1, 0.82, 0.35);
  await expect(heading(page)).toHaveText('#2');
  await editor(page).fill('縦書き');
  await page.getByRole('checkbox', { name: '复杂背景', exact: true }).check();
  await point(page, 0.48, 0.58);
  await expect(heading(page)).toHaveText('#3');
  await editor(page).fill('点标记');
  await drag(page, 0.1, 0.66, 0.36, 0.87);
  await expect(heading(page)).toHaveText('#4');

  const rectangleMarker = canvas(page).getByRole('button', { name: '标记 1', exact: true });
  await rectangleMarker.hover();
  const classic = page.getByRole('tooltip', { name: '译文预览' }).getByRole('img');
  await expect(classic).toHaveAttribute('alt', '气泡译文', { timeout: 25_000 });
  const classicBox = await bounds(classic);
  await mode(page).selectOption('preview');
  await expect(canvas(page).locator('.marker-number')).toHaveCount(0);
  await expect(page.getByRole('tooltip', { name: '译文预览' })).toHaveCount(0);
  await expect(fills(page)).toHaveCount(2);
  for (const fill of await fills(page).all())
    await expect(fill).toHaveCSS('background-color', 'rgb(217, 237, 196)');

  const horizontal = translationImage(page, '气泡译文');
  const vertical = translationImage(page, '縦書き');
  const positionedPoint = translationImage(page, '点标记');
  for (const image of [horizontal, vertical, positionedPoint]) {
    await expect(image).toBeVisible({ timeout: 25_000 });
    expect(
      await image.evaluate(async (element: HTMLImageElement) => {
        await element.decode();
        return (await fetch(element.currentSrc)).headers.get('Content-Type');
      }),
    ).toBe('image/svg+xml');
  }
  const firstBox = await bounds(horizontal);
  const secondBox = await bounds(vertical);
  expect(firstBox.width).toBeGreaterThan(firstBox.height);
  expect(secondBox.height).toBeGreaterThan(secondBox.width);
  expect(Math.abs(classicBox.width - firstBox.width)).toBeLessThan(1);
  expect(Math.abs(classicBox.height - firstBox.height)).toBeLessThan(1);

  const sheet = await canvasSheetBounds(page);
  await expectCenter(horizontal, sheet.x + sheet.width * 0.23, sheet.y + sheet.height * 0.225);
  await expectCenter(vertical, sheet.x + sheet.width * 0.7, sheet.y + sheet.height * 0.225);
  await expectCenter(positionedPoint, sheet.x + sheet.width * 0.48, sheet.y + sheet.height * 0.58);
  const background = (image: Locator) =>
    image.evaluate((element) => {
      let ancestor = element.parentElement;
      while (ancestor && !ancestor.classList.contains('canvas-sheet')) {
        const color = getComputedStyle(ancestor).backgroundColor;
        if (color !== 'rgba(0, 0, 0, 0)') return color;
        ancestor = ancestor.parentElement;
      }
    });
  await expect.poll(() => background(horizontal)).toBe('rgb(217, 237, 196)');
  await expect.poll(() => background(vertical)).toBe('rgb(24, 60, 84)');
  await expect.poll(() => background(positionedPoint)).toBe('rgb(255, 255, 255)');

  await page.mouse.move(sheet.x + sheet.width / 2, sheet.y + sheet.height / 2);
  await page.keyboard.down(mod);
  await page.mouse.wheel(0, -250);
  await page.keyboard.up(mod);
  await expect
    .poll(async () => (await bounds(horizontal)).width / firstBox.width)
    .toBeGreaterThan(1.5);
  const zoomed = await canvasSheetBounds(page);
  expect((await bounds(horizontal)).width / firstBox.width).toBeCloseTo(
    zoomed.width / sheet.width,
    2,
  );
  await expectCenter(horizontal, zoomed.x + zoomed.width * 0.23, zoomed.y + zoomed.height * 0.225);

  const settings = await openSettings(page, '编辑');
  await settings.getByLabel('预览默认背景色').fill('#b7dce8');
  await settings.getByRole('checkbox', { name: '自动识别矩形背景色' }).uncheck();
  await page.keyboard.press('Escape');
  await expect(fills(page).first()).toHaveCSS('background-color', 'rgb(183, 220, 232)');
  await expect.poll(() => background(vertical)).toBe('rgb(183, 220, 232)');
});

test('text and direction update only their own preview and same-color moves retain the SVG', async ({
  page,
}) => {
  await createProject(page);
  await drag(page, 0.1, 0.14, 0.34, 0.38);
  await expect(heading(page)).toHaveText('#1');
  await editor(page).fill('初始排版');
  await point(page, 0.7, 0.6);
  await expect(heading(page)).toHaveText('#2');
  await editor(page).fill('相邻标记');
  await mode(page).selectOption('preview');

  const initialSrc = await decodedSource(translationImage(page, '初始排版'));
  const siblingImage = translationImage(page, '相邻标记');
  await decodedSource(siblingImage);
  const sibling = await watchPreview(siblingImage);

  await row(page, 1).click();
  await expect(heading(page)).toHaveText('#1');
  await editor(page).fill('更新后的排版');
  const edited = translationImage(page, '更新后的排版');
  await expect.poll(() => edited.getAttribute('src')).not.toBe(initialSrc);
  const changedSrc = await decodedSource(edited);
  const vertical = await bounds(edited);
  expect(vertical.height).toBeGreaterThan(vertical.width);
  await sibling.expectUnchanged();

  await page.getByRole('checkbox', { name: '横排', exact: true }).check();
  await expect.poll(() => edited.getAttribute('src')).not.toBe(changedSrc);
  await decodedSource(edited);
  const horizontal = await bounds(edited);
  expect(horizontal.width).toBeGreaterThan(horizontal.height);
  const moved = await watchPreview(edited);

  const sheet = await canvasSheetBounds(page);
  await drag(page, 0.14, 0.2, 0.2, 0.26);
  await expectCenter(edited, sheet.x + sheet.width * 0.28, sheet.y + sheet.height * 0.32);
  await expect(fills(page).first()).toHaveCSS('background-color', 'rgb(217, 237, 196)');
  await point(page, 0.57, 0.72);
  await expect(row(page, 3)).toBeVisible();
  await expect(creationPulses(page)).toHaveClass(/\breleased\b/);
  await expect(creationPulses(page)).toHaveCount(0, { timeout: 2_500 });
  await expect(markerImage(page, 3)).toHaveCount(0);

  await moved.expectUnchanged();
  await sibling.expectUnchanged();
  await moved.dispose();
  await sibling.dispose();
});

test('pending previews retain the previous SVG and obsolete results cannot cross edits or pages', async ({
  page,
}) => {
  await holdTypstReplies(page);
  await createProject(page, 2);
  await point(page, 0.27, 0.24);
  await expect(heading(page)).toHaveText('#1');
  await editor(page).fill('先前排版');
  await point(page, 0.66, 0.64);
  await expect(heading(page)).toHaveText('#2');
  await editor(page).fill('稳定的译文');
  await mode(page).selectOption('preview');

  const image = markerImage(page, 1);
  const previousSrc = await decodedSource(image);
  const siblingImage = translationImage(page, '稳定的译文');
  await decodedSource(siblingImage);
  const sibling = await watchPreview(siblingImage);
  const previous = await watchPreview(image);
  const gate = await page.evaluateHandle(
    () => (window as unknown as { markerRenderGate: RenderGate }).markerRenderGate,
  );
  const waitForReply = (snippet: string) =>
    expect.poll(() => gate.evaluate((value, text) => value.replies.has(text), snippet)).toBe(true);
  const releaseReply = (snippet: string) =>
    gate.evaluate((value, text) => {
      const release = value.replies.get(text);
      value.replies.delete(text);
      release?.();
    }, snippet);

  await row(page, 1).click();
  await expect(heading(page)).toHaveText('#1');
  await page.getByRole('button', { name: 'Typst 源码', exact: true }).click();
  const source = page.getByRole('textbox', { name: 'Typst 源码', exact: true });
  const staleError = '#missing-obsolete-function()';
  const latest = '只显示最新版本';
  await gate.evaluate((value, held) => value.hold.push(...held), [staleError, latest]);
  await source.fill(staleError);
  await waitForReply(staleError);
  await previous.expectUnchanged();
  await source.fill('过渡版本');
  await source.fill(latest);
  await expect(row(page, 1)).toContainText(latest);
  await releaseReply(staleError);
  await waitForReply(latest);
  await previous.expectUnchanged();
  await releaseReply(latest);
  await expect.poll(() => image.getAttribute('src')).not.toBe(previousSrc);
  await decodedSource(image);
  await expect
    .poll(() =>
      page.evaluate(
        (url) =>
          fetch(url).then(
            () => true,
            () => false,
          ),
        previousSrc,
      ),
    )
    .toBe(false);
  await previous.dispose();
  await sibling.expectUnchanged();

  await source.fill('#missing-latest-function()');
  await expect(image).toHaveCount(0);
  await sibling.expectUnchanged();
  await source.fill('恢复排版');
  const recoveredSrc = await decodedSource(image);
  await source.press(`${mod}+a`);
  await source.press('Backspace');
  await expect(source).toHaveText('');
  await expect(image).toHaveCount(0);
  await sibling.expectUnchanged();
  await sibling.dispose();

  const next = '切页时尚未返回';
  await gate.evaluate((value, snippet) => value.hold.push(snippet), next);
  await source.fill(next);
  await waitForReply(next);
  await page.getByRole('button', { name: '图片 2 markers-2.png', exact: true }).click();
  await expect(canvas(page).getByRole('img', { name: 'markers-2.png' })).toBeVisible();
  await releaseReply(next);
  await expect(image).toHaveCount(0);
  await expect(siblingImage).toHaveCount(0);
  await page.getByRole('button', { name: '图片 1 markers-1.png', exact: true }).click();
  expect(await decodedSource(image)).not.toBe(recoveredSrc);
  await gate.dispose();
});

test('preview mode supports selecting and editing painted markers and creating new markers', async ({
  page,
}) => {
  await createProject(page);
  const decoder = await page.evaluateHandle(() => {
    const counter = { calls: 0 };
    window.createImageBitmap = new Proxy(window.createImageBitmap, {
      apply(target, receiver, args) {
        counter.calls++;
        return Reflect.apply(target, receiver, args);
      },
    });
    return counter;
  });
  await mode(page).selectOption('preview');
  await drag(page, 0.16, 0.17, 0.39, 0.41);
  await expect(heading(page)).toHaveText('#1');
  await expect(fills(page)).toHaveCount(1);
  await point(page, 0.65, 0.68);
  await expect(heading(page)).toHaveText('#2');
  await expect(canvas(page).getByRole('button', { name: /^调整标记/ })).toHaveCount(0);
  await editor(page).fill('点译文');
  await expect(translationImage(page, '点译文')).toBeVisible({ timeout: 25_000 });
  await fills(page).first().click();
  await expect(heading(page)).toHaveText('#1');
  await expect(canvas(page).getByRole('button', { name: /^调整标记/ })).toHaveCount(8);
  const old = await bounds(fills(page).first());
  await drag(page, 0.28, 0.29, 0.35, 0.35);
  const moved = await bounds(fills(page).first());
  expect(moved.x).toBeGreaterThan(old.x + 20);
  expect(moved.y).toBeGreaterThan(old.y + 20);
  const handle = await bounds(
    canvas(page).getByRole('button', { name: '调整标记 se', exact: true }),
  );
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + 34, handle.y + 24, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(async () => (await bounds(fills(page).first())).width)
    .toBeGreaterThan(moved.width + 20);
  await translationImage(page, '点译文').click();
  await expect(heading(page)).toHaveText('#2');
  await expect(canvas(page).getByRole('button', { name: /^调整标记/ })).toHaveCount(0);
  await expect(fills(page).first()).toHaveCSS('background-color', 'rgb(217, 237, 196)');
  expect(await decoder.evaluate((counter) => counter.calls)).toBe(1);
});

test('a point appears only on release and gains its ordinal with the marker acknowledgement', async ({
  page,
}) => {
  await holdMarkerAddReplies(page);
  await createProject(page);
  const replies = await page.evaluateHandle(
    () => (window as unknown as { markerAddReplies: Array<() => void> }).markerAddReplies,
  );
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await mode(page).selectOption('preview');
  const sheet = await canvasSheetBounds(page);
  const pulse = creationPulses(page);

  await moveOnSheet(page, sheet, 0.3, 0.4);
  await page.mouse.down();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(pulse).toHaveCount(0);
  await expect(row(page, 1)).toHaveCount(0);

  await page.mouse.up();
  await expect(pulse).toHaveClass(/\bpoint\b/);
  await expect(pulse).toHaveClass(/\breleased\b/);
  await expect(pulse.locator('svg.point-pin')).toBeVisible();
  await expect(pulse).toHaveCSS('pointer-events', 'none');
  await expect.poll(() => replies.evaluate((queued) => queued.length)).toBe(1);
  await expect(pulse.locator('.marker-number')).toHaveCount(0);
  await expect(row(page, 1)).toHaveCount(0);

  await replies.evaluate((queued) => queued.shift()?.());
  await expect(pulse.locator('.marker-number')).toHaveText('1');
  await expect(row(page, 1)).toBeVisible();
  await expect(pulse).toHaveCount(0, { timeout: 2_500 });
  await expect(row(page, 1)).toBeVisible();
  await replies.dispose();
});

test('a rectangle stays in the same passive overlay from drag through its one-second hold and fade', async ({
  page,
}) => {
  await createProject(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await mode(page).selectOption('preview');
  const sheet = await canvasSheetBounds(page);
  const pulse = creationPulses(page);

  await moveOnSheet(page, sheet, 0.18, 0.25);
  await page.mouse.down();
  await moveOnSheet(page, sheet, 0.45, 0.58);
  await expect(pulse).toHaveClass(/\brectangle\b/);
  await expect(pulse).not.toHaveClass(/\breleased\b/);
  await expect(pulse).toHaveCSS('pointer-events', 'none');
  await expect(pulse).toHaveCSS('border-top-style', 'solid');
  await expect(pulse.locator('.marker-number')).toHaveCount(0);
  const drawing = await pulse.elementHandle();
  const beforeRelease = await bounds(pulse);

  await page.mouse.up();
  await expect(pulse).toHaveClass(/\breleased\b/);
  expect(await pulse.evaluate((element, original) => element === original, drawing)).toBe(true);
  expect(await bounds(pulse)).toEqual(beforeRelease);
  const timing = await pulse.evaluate((element) => {
    const { delay, duration } = element.getAnimations()[0].effect!.getTiming();
    return { delay, duration };
  });
  expect(timing).toEqual({ delay: 1_000, duration: 160 });
  await expect(pulse.locator('.marker-number')).toHaveText('1');
  await expect(pulse).toHaveCount(0, { timeout: 2_500 });
  await expect(fills(page)).toHaveCount(1);
  await drawing?.dispose();
});

test('short and single-axis drags become points and rapid additions keep separate pulses', async ({
  page,
}) => {
  await createProject(page);
  await mode(page).selectOption('preview');
  const sheet = await canvasSheetBounds(page);
  const pulses = creationPulses(page);

  await moveOnSheet(page, sheet, 0.22, 0.25);
  await page.mouse.down();
  await moveOnSheet(page, sheet, 0.225, 0.255);
  await expect(pulses).toHaveCount(0);
  await page.mouse.up();
  await expect(pulses).toHaveCount(1);

  await moveOnSheet(page, sheet, 0.45, 0.63);
  await page.mouse.down();
  await moveOnSheet(page, sheet, 0.73, 0.63);
  await expect(pulses).toHaveCount(1);
  await page.mouse.up();
  await expect(pulses).toHaveCount(2);
  await expect(pulses.and(canvas(page).locator('.point.released'))).toHaveCount(2);
  await expect(pulses.locator('.marker-number')).toHaveText(['1', '2']);
  await expect(fills(page)).toHaveCount(0);
  await expect(pulses).toHaveCount(0, { timeout: 2_500 });
  await expect(row(page, 2)).toBeVisible();
});

test('creation previews clear on drawing cancellation and stay scoped to the current page and mode', async ({
  page,
}) => {
  await createProject(page, 2);
  await mode(page).selectOption('preview');
  const sheet = await canvasSheetBounds(page);
  const pulses = creationPulses(page);

  await moveOnSheet(page, sheet, 0.2, 0.25);
  await page.mouse.down();
  await moveOnSheet(page, sheet, 0.45, 0.57);
  await expect(pulses).toHaveClass(/\brectangle\b/);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(pulses).toHaveCount(0);
  await expect(row(page, 1)).toHaveCount(0);

  await point(page, 0.3, 0.55);
  await expect(pulses).toHaveClass(/\breleased\b/);
  await page.getByRole('button', { name: '图片 2 markers-2.png', exact: true }).click();
  await expect(canvas(page).getByRole('img', { name: 'markers-2.png' })).toBeVisible();
  await expect(pulses).toHaveCount(0);
  await page.getByRole('button', { name: '图片 1 markers-1.png', exact: true }).click();
  await expect(row(page, 1)).toBeVisible();
  await expect(pulses).toHaveCount(0);

  await point(page, 0.55, 0.68);
  await expect(pulses).toHaveClass(/\breleased\b/);
  await mode(page).selectOption('classic');
  await expect(pulses).toHaveCount(0);
  await expect(canvas(page).getByRole('button', { name: '标记 2', exact: true })).toBeVisible();
  await mode(page).selectOption('preview');
  await expect(pulses).toHaveCount(0);
});

test('hidden mode reveals only the latest selection and turns canvas drawing into browsing', async ({
  page,
}) => {
  await createProject(page, 2);
  await point(page, 0.27, 0.24);
  await expect(heading(page)).toHaveText('#1');
  await point(page, 0.65, 0.66);
  await expect(heading(page)).toHaveText('#2');
  const secondPage = page.getByRole('button', { name: '图片 2 markers-2.png', exact: true });
  await secondPage.click();
  await expect(canvas(page).getByRole('img', { name: 'markers-2.png' })).toBeVisible();
  await point(page, 0.43, 0.43);
  await expect(heading(page)).toHaveText('#1');
  await page.getByRole('button', { name: '图片 1 markers-1.png', exact: true }).click();
  await point(page, 0.77, 0.32);
  await expect(heading(page)).toHaveText('#3');
  const sheet = await canvasSheetBounds(page);
  await page.mouse.move(sheet.x + sheet.width * 0.35, sheet.y + sheet.height * 0.45);
  await page.mouse.down();
  await mode(page).selectOption('hidden');
  await page.mouse.move(sheet.x + sheet.width * 0.5, sheet.y + sheet.height * 0.55);
  await page.mouse.up();

  const pulse = canvas(page).locator('.canvas-marker-pulse');
  await expect(pulse).toHaveCount(0);
  await expect(canvas(page).getByRole('button', { name: /^标记 \d+$/ })).toHaveCount(0);
  await point(page, 0.45, 0.42);
  const before = await canvasSheetBounds(page);
  await drag(page, 0.45, 0.42, 0.53, 0.51);
  const after = await canvasSheetBounds(page);
  expect(after.x - before.x).toBeGreaterThan(20);
  expect(after.y - before.y).toBeGreaterThan(20);
  await expect(row(page, 4)).toHaveCount(0);
  await expect(pulse).toHaveCount(0);

  await row(page, 1).click();
  await expect(pulse).toHaveText('1');
  await expect(pulse).toHaveCSS('pointer-events', 'none');
  await editor(page).press('Tab');
  await expect(pulse).toHaveText('2');
  await expect(pulse).toHaveCount(1);
  await expect(pulse).toHaveCount(0, { timeout: 2_500 });
  await page.getByRole('button', { name: '定位标记 2', exact: true }).click();
  await expect(pulse).toHaveText('2');
  await editor(page).press('Tab');
  await expect(pulse).toHaveText('3');
  await editor(page).press('Tab');
  await expect(canvas(page).getByRole('img', { name: 'markers-2.png' })).toBeVisible();
  await expect(pulse).toHaveText('1');
  await mode(page).selectOption('classic');
  await expect(pulse).toHaveCount(0);
  await expect(canvas(page).getByRole('button', { name: '标记 1', exact: true })).toBeVisible();
});
