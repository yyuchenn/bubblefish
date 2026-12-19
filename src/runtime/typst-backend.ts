export interface TypstResource {
  path: string;
  bytes: Uint8Array;
  kind: 'font' | 'asset';
}

export interface TypstPackage {
  spec: string;
  entrypoint: string;
}

export interface TypstRenderRequest {
  snippet: string;
  vertical: boolean;
  width: number;
  height: number;
  foreground: string;
  language?: string;
  preamble?: string;
  package?: TypstPackage;
  resourceRevision?: number;
  resources?: readonly TypstResource[];
}

export interface TypstDiagnostic {
  severity: 'error' | 'warning';
  message: string;
  line?: number;
}

export interface TypstRenderResult {
  svg: string;
  width: number;
  height: number;
  truncated: boolean;
  diagnostics: TypstDiagnostic[];
}

export interface TypstFontFamilyPreview {
  family: string;
  svg?: string;
  width?: number;
  height?: number;
}

export class TypstRenderError extends Error {
  constructor(
    message: string,
    readonly diagnostics: TypstDiagnostic[],
  ) {
    super(message);
    this.name = 'TypstRenderError';
  }
}

type RendererReply =
  | ({ status: 'rendered' } & TypstRenderResult)
  | { status: 'fontPreview'; families: TypstFontFamilyPreview[] }
  | { status: 'error'; message: string; diagnostics: TypstDiagnostic[] }
  | { status: 'missingResources' };

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const fontPreviewHeader = encoder.encode(JSON.stringify({ operation: 'fontPreview' }));
const noResources: readonly TypstResource[] = [];
const resourcePrefix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const maxRequestSize = 96 * 1024 * 1024;
let loadedKey: string | undefined;
let revision = 0;
let implicitResources: readonly TypstResource[] | undefined;
let latest = 0;
let tail = Promise.resolve();

function encodeFrame(header: Uint8Array, payloadLength: number) {
  const bufferLength = 4 + header.length + payloadLength;
  if (bufferLength > maxRequestSize) throw new Error('Typst 资源合计超过 96 MiB');
  const bytes = new Uint8Array(bufferLength);
  new DataView(bytes.buffer).setUint32(0, header.length, true);
  bytes.set(header, 4);
  return bytes;
}

function encode(request: TypstRenderRequest, resourceKey: string, includeResources: boolean) {
  const { resources = noResources, resourceRevision: _, ...fields } = request;
  let bytesLength = 0;
  const attachments = includeResources
    ? resources.map((file) => {
        const offset = bytesLength;
        bytesLength += file.bytes.byteLength;
        return { path: file.path, kind: file.kind, offset, length: file.bytes.byteLength };
      })
    : undefined;
  const header = encoder.encode(JSON.stringify({ ...fields, resourceKey, resources: attachments }));
  const bytes = encodeFrame(header, bytesLength);
  if (attachments) {
    for (let index = 0; index < resources.length; index++) {
      bytes.set(resources[index].bytes, 4 + header.length + attachments[index].offset);
    }
  }
  return bytes;
}

async function transmit(bytes: Uint8Array<ArrayBuffer>) {
  const response = __DESKTOP__
    ? await (await import('@tauri-apps/api/core')).invoke<ArrayBuffer>('typst_render', bytes)
    : await (await import('./typst-web')).renderInWorker(bytes);
  return JSON.parse(decoder.decode(response)) as RendererReply;
}

async function render(request: TypstRenderRequest) {
  const resources = request.resources ?? noResources;
  if (request.resourceRevision === undefined && implicitResources !== resources) {
    implicitResources = resources;
    revision++;
  }
  const resourceKey = `${resourcePrefix}:${request.resourceRevision ?? `auto-${revision}`}:${request.language ?? ''}`;
  let reply = await transmit(encode(request, resourceKey, resourceKey !== loadedKey));
  if (reply.status === 'missingResources') {
    reply = await transmit(encode(request, resourceKey, true));
  }
  if (reply.status === 'missingResources') throw new Error('Typst 渲染器无法载入资源');
  loadedKey = resourceKey;
  if (reply.status === 'error') throw new TypstRenderError(reply.message, reply.diagnostics);
  if (reply.status !== 'rendered') throw new Error('无法读取 Typst 渲染结果');
  return reply;
}

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = tail.then(operation);
  tail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function renderTypst(request: TypstRenderRequest): Promise<TypstRenderResult> {
  const sequence = ++latest;
  return enqueue(() => {
    if (sequence !== latest) throw new DOMException('预览请求已更新', 'AbortError');
    return render(request);
  });
}

export function renderQueuedTypst(
  request: TypstRenderRequest,
  signal: AbortSignal,
): Promise<TypstRenderResult> {
  return enqueue(() => {
    signal.throwIfAborted();
    return render(request);
  });
}

export function previewTypstFont(
  resource: TypstResource,
  signal?: AbortSignal,
): Promise<TypstFontFamilyPreview[]> {
  return enqueue(async () => {
    signal?.throwIfAborted();
    const request = encodeFrame(fontPreviewHeader, resource.bytes.byteLength);
    request.set(resource.bytes, 4 + fontPreviewHeader.byteLength);
    const reply = await transmit(request);
    signal?.throwIfAborted();
    if (reply.status === 'error') throw new TypstRenderError(reply.message, reply.diagnostics);
    if (reply.status !== 'fontPreview') throw new Error('无法读取 Typst 字体预览');
    return reply.families;
  });
}
