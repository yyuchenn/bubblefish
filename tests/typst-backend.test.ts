import { expect, test, vi } from 'vitest';
import {
  previewTypstFont,
  renderTypst,
  type TypstRenderRequest,
} from '../src/runtime/typst-backend';
import {
  defaultTypstPreferences,
  previewInlineTypesetting,
  previewTypesetting,
} from '../src/runtime/typst-preferences';
import { renderInWorker } from '../src/runtime/typst-web';

vi.mock('../src/runtime/typst-web', () => ({ renderInWorker: vi.fn() }));

test('font previews share the transport queue and retain the existing render context', async () => {
  const font = { path: 'fonts/font.ttf', kind: 'font', bytes: new Uint8Array([1, 2, 3]) } as const;
  const request: TypstRenderRequest = {
    snippet: '漫画',
    vertical: false,
    width: 100,
    height: 100,
    foreground: '#000',
    resources: [font],
  };
  const rendered = {
    status: 'rendered',
    svg: '<svg/>',
    width: 100,
    height: 100,
    truncated: false,
    diagnostics: [],
  };
  const families = [{ family: 'An Uploaded Family' }];
  const received: { header: Record<string, unknown>; payload: number[] }[] = [];
  vi.mocked(renderInWorker).mockImplementation(async (bytes) => {
    const headerLength = new DataView(bytes.buffer).getUint32(0, true);
    const payloadOffset = 4 + headerLength;
    const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, payloadOffset)));
    received.push({ header, payload: [...bytes.subarray(payloadOffset)] });
    const result =
      header.operation === 'fontPreview' ? { status: 'fontPreview', families } : rendered;
    return new TextEncoder().encode(JSON.stringify(result)).buffer;
  });

  const pendingRender = renderTypst(request);
  const pendingFont = previewTypstFont(font);
  await expect(pendingRender).resolves.toEqual(rendered);
  await expect(pendingFont).resolves.toEqual(families);
  await expect(renderTypst(request)).resolves.toEqual(rendered);

  expect(received).toHaveLength(3);
  expect(received[0]).toMatchObject({
    header: { resources: [{ path: font.path, kind: 'font', offset: 0, length: 3 }] },
    payload: [1, 2, 3],
  });
  expect(received[1]).toEqual({
    header: { operation: 'fontPreview' },
    payload: [1, 2, 3],
  });
  expect(received[2].header.resourceKey).toBe(received[0].header.resourceKey);
  expect(received[2].header).not.toHaveProperty('resources');
  expect(received[2].payload).toEqual([]);
});

test('an abandoned font preview skips the worker', async () => {
  const font = { path: 'fonts/font.ttf', kind: 'font', bytes: new Uint8Array([1]) } as const;
  const cancellation = new AbortController();
  const pending = previewTypstFont(font, cancellation.signal);
  cancellation.abort();
  await expect(pending).rejects.toHaveProperty('name', 'AbortError');
  expect(renderInWorker).not.toHaveBeenCalled();
});

test('inline translations render in order and leave room for the latest interactive preview', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(Uint8Array.of(1)));
  const profile = { ...defaultTypstPreferences };
  const request = (snippet: string) => ({
    snippet,
    vertical: false,
    width: 100,
    height: 100,
    foreground: '#000',
    language: 'simplifiedChinese',
  });
  let markFirstStarted!: () => void;
  const firstStarted = new Promise<void>((resolve) => {
    markFirstStarted = resolve;
  });
  let finishFirst!: () => void;
  const firstFinished = new Promise<void>((resolve) => {
    finishFirst = resolve;
  });
  const received: string[] = [];
  vi.mocked(renderInWorker).mockImplementation(async (bytes) => {
    const headerLength = new DataView(bytes.buffer).getUint32(0, true);
    const { snippet } = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + headerLength)));
    received.push(snippet);
    if (snippet === 'first') {
      markFirstStarted();
      await firstFinished;
    }
    return new TextEncoder().encode(
      JSON.stringify({
        status: 'rendered',
        svg: '<svg/>',
        width: 100,
        height: 100,
        truncated: false,
        diagnostics: [],
      }),
    ).buffer;
  });

  const active = new AbortController();
  const abandoned = new AbortController();
  const first = previewInlineTypesetting(profile, request('first'), active.signal);
  const skipped = previewInlineTypesetting(profile, request('skip'), abandoned.signal);
  const second = previewInlineTypesetting(profile, request('second'), active.signal);
  const duplicate = previewInlineTypesetting(profile, request('second'), active.signal);
  await firstStarted;
  abandoned.abort();
  const skippedCheck = expect(skipped).rejects.toHaveProperty('name', 'AbortError');
  const obsolete = previewTypesetting(profile, request('outdated'));
  const hover = previewTypesetting(profile, request('hover'));
  const obsoleteCheck = expect(obsolete).rejects.toHaveProperty('name', 'AbortError');
  finishFirst();

  await Promise.all([first, skippedCheck, second, duplicate, hover, obsoleteCheck]);
  expect(received).toEqual(['first', 'hover', 'second']);
});
