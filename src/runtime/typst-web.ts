let worker: Worker | undefined;
let initialized = false;

export function renderInWorker(bytes: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  const active = (worker ??= new Worker(new URL('./typst-worker.ts', import.meta.url), {
    type: 'module',
  }));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail('Typst 预览超时'), initialized ? 6000 : 30000);
    const clear = () => {
      clearTimeout(timer);
      active.onmessage = null;
      active.onerror = null;
      active.onmessageerror = null;
    };
    const fail = (reason: string) => {
      clear();
      active.terminate();
      worker = undefined;
      initialized = false;
      reject(new Error(reason));
    };
    active.onmessage = ({ data }: MessageEvent<ArrayBuffer | { error: string }>) => {
      if (!(data instanceof ArrayBuffer)) {
        fail(data.error);
        return;
      }
      clear();
      initialized = true;
      resolve(data);
    };
    active.onerror = () => fail('Typst 渲染器启动失败');
    active.onmessageerror = () => fail('无法读取 Typst 渲染结果');
    active.postMessage(bytes.buffer, [bytes.buffer]);
  });
}
