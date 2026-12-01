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

export class TypstRenderError extends Error {
  constructor(
    message: string,
    readonly diagnostics: TypstDiagnostic[],
  ) {
    super(message);
    this.name = 'TypstRenderError';
  }
}

type RenderReply =
  | ({ status: 'rendered' } & TypstRenderResult)
  | { status: 'error'; message: string; diagnostics: TypstDiagnostic[] }
  | { status: 'missingResources' };

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const noResources: readonly TypstResource[] = [];
const resourcePrefix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const maxRequestSize = 96 * 1024 * 1024;
let loadedKey: string | undefined;
let revision = 0;
let implicitResources: readonly TypstResource[] | undefined;
let latest = 0;
let tail = Promise.resolve();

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
  const bufferLength = 4 + header.length + bytesLength;
  if (bufferLength > maxRequestSize) throw new Error('Typst 资源合计超过 96 MiB');
  const bytes = new Uint8Array(bufferLength);
  new DataView(bytes.buffer).setUint32(0, header.length, true);
  bytes.set(header, 4);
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
  return JSON.parse(decoder.decode(response)) as RenderReply;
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
  return reply;
}

export function renderTypst(request: TypstRenderRequest): Promise<TypstRenderResult> {
  const sequence = ++latest;
  const result = tail.then(() => {
    if (sequence !== latest) throw new DOMException('预览请求已更新', 'AbortError');
    return render(request);
  });
  tail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
