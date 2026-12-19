import { strFromU8, unzipSync } from 'fflate';
import { openDatabase } from './indexed-db';
import {
  renderQueuedTypst,
  renderTypst,
  type TypstRenderRequest,
  type TypstRenderResult,
} from './typst-backend';

type Resource = NonNullable<TypstRenderRequest['resources']>[number];

export interface TypstPackage {
  spec: string;
  entrypoint: string;
  files: Resource[];
}

export interface TypstPreferences {
  packageSpec: string;
  preamble: string;
  packages: TypstPackage[];
  resources: Resource[];
}

export const defaultTypstPreferences: TypstPreferences = {
  packageSpec: '',
  preamble: '',
  packages: [],
  resources: [],
};

const maxResources = 64 * 1024 * 1024;
const fontRegions = new Map([
  ['simplifiedChinese', 'SC'],
  ['traditionalChinese', 'TC'],
  ['japanese', 'JP'],
]);
const typstLanguages = new Map([
  ['simplifiedChinese', 'zh-Hans'],
  ['traditionalChinese', 'zh-Hant'],
  ['japanese', 'ja'],
  ['english', 'en'],
]);

function openPreferences(): Promise<IDBDatabase> {
  return openDatabase('bubblefish-typst', 'Typst 设置存储', { settings: undefined });
}

export async function readTypstPreferences(): Promise<TypstPreferences> {
  const db = await openPreferences();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('settings').objectStore('settings').get('renderer');
      request.onsuccess = () => resolve(request.result ?? defaultTypstPreferences);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export async function saveTypstPreferences(preferences: TypstPreferences): Promise<void> {
  const db = await openPreferences();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('settings', 'readwrite');
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.objectStore('settings').put(preferences, 'renderer');
    });
  } finally {
    db.close();
  }
}

function virtualPath(path: string) {
  if (
    path.length > 512 ||
    /[\\:\u0000-\u001f]/.test(path) ||
    path.split('/').some((part) => !part || part === '..' || part === '.')
  )
    throw new Error(`无效的 Typst 文件路径：${path}`);
  return path;
}

export async function readTypstPackage(file: File): Promise<TypstPackage> {
  if (file.size > maxResources) throw new Error('Typst 宏包超过 64 MiB');
  let bytes = 0;
  const names = new Set<string>();
  const archive = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter(entry) {
      if (entry.name.endsWith('/')) return false;
      const path = virtualPath(entry.name);
      if (names.has(path)) throw new Error(`宏包含有重复的文件：${path}`);
      names.add(path);
      bytes += entry.originalSize;
      if (bytes > maxResources) throw new Error('Typst 宏包解压后超过 64 MiB');
      return true;
    },
  });
  const manifests = Object.keys(archive).filter((path) => /^(?:[^/]+\/)?typst\.toml$/.test(path));
  if (manifests.length !== 1) throw new Error('宏包必须包含一个 typst.toml');
  const manifest = manifests[0];
  const root = manifest.slice(0, -'typst.toml'.length);
  const header = strFromU8(archive[manifest]).split(/^\s*\[package\]\s*(?:#[^\n]*)?$/m)[1];
  const section = header?.split(/^\s*\[/m)[0] ?? '';
  const read = (name: string) =>
    section.match(new RegExp(`^[ \\t]*${name}\\s*=\\s*(["'])(.*?)\\1\\s*(?:#.*)?$`, 'm'))?.[2];
  const name = read('name');
  const version = read('version');
  const entrypoint = read('entrypoint');
  if (!name || !/^[a-z][a-z0-9-]*$/.test(name) || !version || !/^\d+\.\d+\.\d+$/.test(version))
    throw new Error('typst.toml 需要有效的包名和固定版本');
  if (!entrypoint || !entrypoint.endsWith('.typ') || !archive[root + virtualPath(entrypoint)])
    throw new Error('typst.toml 指定的入口文件不存在');
  if (name === 'bubblefish-manga' && version === '0.1.0')
    throw new Error('请为自定义包指定与内置漫画包不同的名称或版本');
  const prefix = `packages/local/${name}/${version}/`;
  return {
    spec: `@local/${name}:${version}`,
    entrypoint,
    files: Object.entries(archive)
      .filter(([path]) => path.startsWith(root))
      .map(([path, bytes]) => ({ path: prefix + path.slice(root.length), bytes, kind: 'asset' })),
  };
}

export async function readTypstResources(
  files: File[],
  kind: Resource['kind'],
): Promise<Resource[]> {
  if (files.reduce((size, file) => size + file.size, 0) > maxResources)
    throw new Error('导入的 Typst 资源超过 64 MiB');
  return Promise.all(
    files.map(async (file) => {
      const name = virtualPath(file.name);
      if (kind === 'font' && !/\.(ttf|otf|ttc|otc)$/i.test(name))
        throw new Error(`字体格式需为 TTF、OTF、TTC 或 OTC：${name}`);
      return {
        path: `${kind === 'font' ? 'fonts' : 'assets'}/${name}`,
        bytes: new Uint8Array(await file.arrayBuffer()),
        kind,
      };
    }),
  );
}

const fonts = new Map<string, Promise<Resource>>();
function bundledFont(language: string) {
  const region = fontRegions.get(language) ?? 'SC';
  const filename = `NotoSans${region}-VF.ttf`;
  let resource = fonts.get(filename);
  if (!resource) {
    resource = fetch(`${import.meta.env.BASE_URL}typst-fonts/${filename}`)
      .then(async (response) => {
        if (!response.ok) throw new Error(`无法加载默认字体 ${filename}`);
        return {
          path: `builtin-fonts/${filename}`,
          bytes: new Uint8Array(await response.arrayBuffer()),
          kind: 'font' as const,
        };
      })
      .catch((error) => {
        fonts.delete(filename);
        throw error;
      });
    fonts.set(filename, resource);
  }
  return resource;
}

let resourceRevision = 0;
const previews = new Map<string, TypstRenderResult>();
let previewSize = 0;
const contexts = new WeakMap<
  TypstPreferences,
  Map<
    string,
    Promise<{
      resources: Resource[];
      resourceRevision: number;
    }>
  >
>();

function context(preferences: TypstPreferences, language: string) {
  let current = contexts.get(preferences);
  if (!current) contexts.set(preferences, (current = new Map()));
  const key = __DESKTOP__ ? '' : (fontRegions.get(language) ?? 'SC');
  let value = current.get(key);
  if (!value) {
    const revision = ++resourceRevision;
    const packages = preferences.packages.flatMap((item) => item.files);
    const resources = [...packages, ...preferences.resources];
    if (resources.reduce((size, item) => size + item.bytes.byteLength, 0) > maxResources)
      throw new Error('Typst 设置中的导入资源合计超过 64 MiB');
    value = Promise.resolve()
      .then(async () => ({
        resources: __DESKTOP__ ? resources : [...resources, await bundledFont(language)],
        resourceRevision: revision,
      }))
      .catch((error) => {
        current.delete(key);
        throw error;
      });
    current.set(key, value);
  }
  return value;
}

type PreviewRequest = Pick<
  TypstRenderRequest,
  'snippet' | 'vertical' | 'width' | 'height' | 'foreground'
> & { language: string };

export async function previewTypesetting(
  preferences: TypstPreferences,
  request: PreviewRequest,
  signal?: AbortSignal,
): Promise<TypstRenderResult> {
  signal?.throwIfAborted();
  const pkg = preferences.packages.find((item) => item.spec === preferences.packageSpec);
  const resources = await context(preferences, request.language);
  signal?.throwIfAborted();
  const key = JSON.stringify([resources.resourceRevision, request]);
  const cached = previews.get(key);
  if (cached) {
    previews.delete(key);
    previews.set(key, cached);
    return cached;
  }
  const renderRequest = {
    ...request,
    language: typstLanguages.get(request.language) ?? request.language,
    ...(pkg ? { package: { spec: pkg.spec, entrypoint: pkg.entrypoint } } : {}),
    preamble: preferences.preamble,
    ...resources,
  };
  const result = await (signal
    ? renderQueuedTypst(renderRequest, signal)
    : renderTypst(renderRequest));
  if (result.svg && !previews.has(key)) {
    previews.set(key, result);
    previewSize += result.svg.length;
    while (previews.size > 64 || previewSize > 8 * 1024 * 1024) {
      const first = previews.keys().next().value!;
      previewSize -= previews.get(first)!.svg.length;
      previews.delete(first);
    }
  }
  signal?.throwIfAborted();
  return result;
}

let inlineTail = Promise.resolve();

/** Submit one inline render at a time, so interactive previews can use the renderer between labels. */
export function previewInlineTypesetting(
  preferences: TypstPreferences,
  request: PreviewRequest,
  signal: AbortSignal,
): Promise<TypstRenderResult> {
  const result = inlineTail.then(() => previewTypesetting(preferences, request, signal));
  inlineTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function typesettingForeground(color: string): string {
  const trimmed = color.trim();
  if (/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(trimmed)) return trimmed;
  const match = trimmed.match(/^rgba?\(\s*(\d+)[, ]+\s*(\d+)[, ]+\s*(\d+)/);
  if (!match) return '#202020';
  return `#${match
    .slice(1, 4)
    .map((channel) => Number(channel).toString(16).padStart(2, '0'))
    .join('')}`;
}
