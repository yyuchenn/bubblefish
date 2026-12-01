import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import type { ProjectDocument } from '../src/generated/core';
import type { InstalledPlugin } from '../src/runtime/plugins/types';

const imageUrl = '/tests/fixtures/images/page-1.png';
const imagePath = resolve(`.${imageUrl}`);
const sentinel = 'preserved by schema repair';
const settingsDatabase = 'bubblefish-typst';
const snapshotsDatabase = 'bubblefish';
const pluginsDatabase = 'bubblefish-plugins';
const resourcesDatabase = 'bubblefish-local-resources';

interface SeedStore {
  name: string;
  keyPath: string;
  data: unknown;
}

async function seedDatabase(page: Page, name: string, version: number, store?: SeedStore) {
  await page.evaluate(
    ({ name, version, sentinel, store }) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(name, version);
        request.onupgradeneeded = () => {
          const db = request.result;
          db.createObjectStore('sentinel').put(sentinel, 'value');
          if (store) db.createObjectStore(store.name, { keyPath: store.keyPath }).put(store.data);
        };
        request.onsuccess = () => {
          request.result.close();
          resolve();
        };
        request.onerror = () => reject(request.error);
      }),
    { name, version, sentinel, store },
  );
}

async function schema(page: Page, name: string) {
  return page.evaluate(
    (name) =>
      new Promise<{ version: number; stores: string[]; sentinel: string }>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains('sentinel')) {
            db.close();
            reject(new Error(`${name} lost its existing sentinel store`));
            return;
          }
          const transaction = db.transaction('sentinel');
          const read = transaction.objectStore('sentinel').get('value');
          transaction.oncomplete = () => {
            resolve({
              version: db.version,
              stores: Array.from(db.objectStoreNames),
              sentinel: read.result,
            });
            db.close();
          };
          transaction.onerror = () => {
            db.close();
            reject(transaction.error);
          };
        };
        request.onerror = () => reject(request.error);
      }),
    name,
  );
}

async function ready(page: Page) {
  await expect(page.locator('.app-shell')).toHaveAttribute('data-ready', 'true', {
    timeout: 30_000,
  });
}

async function projectFixture(page: Page, name: string): Promise<Buffer> {
  const project: ProjectDocument = {
    id: 'schema-project',
    name,
    sourceLanguage: 'japanese',
    targetLanguage: 'simplifiedChinese',
    images: [
      {
        id: 'schema-image',
        assetId: 'schema-asset',
        filename: 'page-1.png',
        width: 0,
        height: 0,
        markers: [
          {
            id: 'schema-marker',
            geometry: { type: 'point', x: 0.3, y: 0.3 },
            translation: { runs: [{ text: '已有译文', marks: [] }], snippet: '已有译文' },
            style: { horizontal: true, overlayText: false },
          },
        ],
      },
    ],
  };
  return Buffer.from(
    await page.evaluate(async (serialized) => {
      const { default: initialize, CoreHost } = await import(
        /* @vite-ignore */ `${location.origin}/src/wasm/bubblefish_wasm.js`
      );
      await initialize();
      const core = new CoreHost();
      try {
        return Array.from(core.encodeProject(JSON.parse(serialized), 'bf') as Uint8Array);
      } finally {
        core.free();
      }
    }, JSON.stringify(project)),
  );
}

async function matchImage(page: Page) {
  const matching = page.getByRole('dialog', { name: '匹配项目图片' });
  await matching.getByLabel('匹配图片', { exact: true }).setInputFiles(imagePath);
  await matching.getByRole('button', { name: '打开项目', exact: true }).click();
  await expect(matching).not.toBeVisible();
}

async function settings(page: Page) {
  await page.locator('.activity-bar').getByRole('button', { name: '设置', exact: true }).click();
  return page
    .getByRole('dialog', { name: '设置与外观', exact: true })
    .getByRole('group', { name: 'Typst 渲染器', exact: true });
}

async function snapshots(page: Page) {
  await page.locator('.activity-bar').getByRole('button', { name: '快照', exact: true }).click();
  return page.getByRole('dialog', { name: '项目快照', exact: true });
}

test('opens a BF and repairs Typst settings and snapshots without losing other stores', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const projectName = '数据库修复项目';
  const preamble = '#set text(fill: rgb("#224466"))';
  const updated = '从修复后的快照恢复';
  await page.clock.install({ time: new Date('2026-10-28T00:00:00Z') });
  // Seed in an inert same-origin page before the application can touch either database.
  await page.goto(imageUrl);
  const project = await projectFixture(page, projectName);
  await seedDatabase(page, settingsDatabase, 1);
  await seedDatabase(page, snapshotsDatabase, 1);

  await page.goto('/');
  await ready(page);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '打开项目', exact: true }).first().click();
  await (
    await chooser
  ).setFiles({
    name: 'repair.bf',
    mimeType: 'application/x-bubblefish',
    buffer: project,
  });
  await matchImage(page);
  await expect(page).toHaveTitle(`${projectName} — Bubblefish`);
  await page.getByRole('button', { name: '翻译项 1', exact: true }).click();
  const editor = page.getByRole('textbox', { name: '翻译内容' });
  await expect(editor).toHaveText('已有译文');

  const profile = await settings(page);
  await profile.getByLabel('Typst 前置代码').fill(preamble);
  await profile.getByRole('button', { name: '验证并应用' }).click();
  await expect(profile.getByRole('status')).toHaveText('已应用 Typst 设置', { timeout: 30_000 });
  await expect(page.locator('.toast')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await editor.fill(updated);
  await expect(page.getByRole('button', { name: '翻译项 1', exact: true })).toContainText(updated);
  await page.clock.runFor(31_500);
  await page.clock.resume();
  await expect(await snapshots(page)).toContainText(projectName);
  await expect(page.locator('.toast')).toHaveCount(0);

  page.once('dialog', (dialog) => dialog.accept());
  await page.reload();
  await ready(page);
  await expect((await settings(page)).getByLabel('Typst 前置代码')).toHaveValue(preamble);
  await page.keyboard.press('Escape');
  await (await snapshots(page)).getByRole('button', { name: '恢复', exact: true }).click();
  await matchImage(page);
  await page.getByRole('button', { name: '翻译项 1', exact: true }).click();
  await expect(editor).toHaveText(updated);
  await expect(page.locator('.toast')).toHaveCount(0);
  expect(await schema(page, settingsDatabase)).toEqual({
    version: 2,
    stores: ['sentinel', 'settings'],
    sentinel,
  });
  expect(await schema(page, snapshotsDatabase)).toEqual({
    version: 2,
    stores: ['sentinel', 'snapshots'],
    sentinel,
  });
});

test('repairs incomplete plugin and local-resource schemas while preserving existing data', async ({
  page,
}) => {
  const installed: InstalledPlugin = {
    manifest: {
      id: 'schema.preserved',
      name: '保留的插件',
      version: '1.0.0',
      apiVersion: 1,
      entrypoints: { web: 'web.js' },
      contributes: {},
    },
    enabled: false,
    config: { preserved: sentinel },
  };
  await page.goto(imageUrl);
  await seedDatabase(page, pluginsDatabase, 4, {
    name: 'plugins',
    keyPath: 'manifest.id',
    data: installed,
  });
  const modelData = 'preserved model data';
  await page.evaluate(
    async ({ name, modelData, sentinel }) => {
      const { BrowserLocalResourceStorage } = await import(
        /* @vite-ignore */ `${location.origin}/src/runtime/plugins/local-resources.ts`
      );
      const storage = new BrowserLocalResourceStorage();
      const bytes = new TextEncoder().encode(modelData);
      const sha256 = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        (byte) => byte.toString(16).padStart(2, '0'),
      ).join('');
      const { token } = await storage.beginImport('schema.model', 'owner', {
        id: 'kept',
        files: [{ path: 'model.onnx', byteLength: bytes.length, sha256 }],
      });
      await storage.writeChunk('schema.model', 'owner', token, 'model.onnx', 0, bytes.buffer);
      await storage.commitImport('schema.model', 'owner', token);
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(name, 4);
        request.onupgradeneeded = () => {
          request.result.deleteObjectStore('imports');
          request.result.createObjectStore('sentinel').put(sentinel, 'value');
        };
        request.onsuccess = () => {
          request.result.close();
          resolve();
        };
        request.onerror = () => reject(request.error);
      });
    },
    { name: resourcesDatabase, modelData, sentinel },
  );
  await page.goto('/');
  await ready(page);
  await page.getByRole('button', { name: '插件管理', exact: true }).click();
  await expect(page.getByRole('article', { name: installed.manifest.name })).toBeVisible();

  const preserved = await page.evaluate(async (serialized) => {
    const installed = JSON.parse(serialized) as InstalledPlugin;
    const { BrowserPluginStorage } = await import(
      /* @vite-ignore */ `${location.origin}/src/runtime/plugins/storage.ts`
    );
    const { BrowserLocalResourceStorage } = await import(
      /* @vite-ignore */ `${location.origin}/src/runtime/plugins/local-resources.ts`
    );
    const plugins = new BrowserPluginStorage();
    const resources = new BrowserLocalResourceStorage();
    const before = await plugins.list();
    const source = new TextEncoder().encode('export function activate() {}');
    const manifest = { ...installed.manifest, id: 'schema.new', name: '新插件' };
    await plugins.install({ manifest, files: new Map([['web.js', source]]) });
    const newPlugin = new TextDecoder().decode(await plugins.read(manifest.id, 'web.js'));
    const model = await resources.read('schema.model', 'kept', 'model.onnx');
    return { before, newPlugin, model: new TextDecoder().decode(model) };
  }, JSON.stringify(installed));
  expect(preserved).toEqual({
    before: [installed],
    newPlugin: 'export function activate() {}',
    model: modelData,
  });
  expect(await schema(page, pluginsDatabase)).toEqual({
    version: 5,
    stores: ['files', 'plugins', 'sentinel'],
    sentinel,
  });
  expect(await schema(page, resourcesDatabase)).toEqual({
    version: 5,
    stores: ['chunks', 'imports', 'sentinel', 'sets'],
    sentinel,
  });
  await expect(page.locator('.toast')).toHaveCount(0);
});

test('two tabs can concurrently read and repair one shared settings database', async ({
  context,
  page,
}) => {
  await page.goto(imageUrl);
  await seedDatabase(page, settingsDatabase, 1);
  const other = await context.newPage();
  await other.goto(imageUrl);
  const read = (tab: Page) =>
    tab.evaluate(async () => {
      const { readTypstPreferences } = await import(
        /* @vite-ignore */ `${location.origin}/src/runtime/typst-preferences.ts`
      );
      return (await readTypstPreferences()).preamble;
    });
  expect(await Promise.all([read(page), read(other)])).toEqual(['', '']);
  expect(await schema(page, settingsDatabase)).toEqual({
    version: 2,
    stores: ['sentinel', 'settings'],
    sentinel,
  });
});
