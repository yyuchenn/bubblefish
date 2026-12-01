/// <reference lib="webworker" />
import { gunzipSync } from 'fflate';
import init, { TypstRenderer } from '../wasm/bubblefish_typst_renderer/bubblefish_typst_renderer';
import compilerUrl from '../wasm/bubblefish_typst_renderer/bubblefish_typst_renderer_bg.wasm.bin?url';

async function initialize() {
  const response = await fetch(compilerUrl);
  if (!response.ok) throw new Error('无法载入 Typst 编译器');
  const asset = new Uint8Array(await response.arrayBuffer());
  // Static hosts can either return the gzip file verbatim or decode it via HTTP.
  const module = asset[0] === 0x1f && asset[1] === 0x8b ? gunzipSync(asset) : asset;
  await init({ module_or_path: module as Uint8Array<ArrayBuffer> });
  return new TypstRenderer();
}

let renderer: Promise<TypstRenderer> | undefined;

self.onmessage = async ({ data }: MessageEvent<ArrayBuffer>) => {
  try {
    const result = (await (renderer ??= initialize())).render(new Uint8Array(data));
    self.postMessage(result.buffer, { transfer: [result.buffer] });
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
