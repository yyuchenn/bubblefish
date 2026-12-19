import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createMarkerPreviewColorSampler,
  dominantMarkerBackground,
  markerPreviewForeground,
} from '../src/runtime/marker-preview-colors';

afterEach(() => vi.unstubAllGlobals());

describe('marker preview colors', () => {
  it('averages the dominant quantized color and skips transparent pixels', () => {
    const pixels = new Uint8ClampedArray([
      202, 234, 170, 255, 204, 237, 172, 128, 206, 239, 174, 255, 21, 28, 25, 255, 10, 10, 10, 127,
      10, 10, 10, 0, 10, 10, 10, 0, 10, 10, 10, 0,
    ]);
    expect(dominantMarkerBackground(pixels)).toBe('#ccedac');
    expect(dominantMarkerBackground(new Uint8ClampedArray([255, 0, 0, 0]))).toBeUndefined();
  });

  it('breaks histogram ties independently of sample order', () => {
    const light = [241, 240, 220, 255];
    const dark = [33, 45, 68, 255];
    expect(dominantMarkerBackground(new Uint8ClampedArray([...light, ...dark]))).toBe('#212d44');
    expect(dominantMarkerBackground(new Uint8ClampedArray([...dark, ...light]))).toBe('#212d44');
  });

  it('adapts the default ink to a light or dark background', () => {
    expect(markerPreviewForeground('#172b43', '#ffffff')).toBe('#172b43');
    expect(markerPreviewForeground('#edf3fc', '#ffffff')).toBe('#000000');
    expect(markerPreviewForeground('#172b43', '#183c54')).toBe('#ffffff');
    expect(markerPreviewForeground('#fff', '#183c54')).toBe('#fff');
  });

  it('decodes one asset, bounds its sampling, caches pixel regions and releases the bitmap', async () => {
    const image = { width: 1000, height: 500, close: vi.fn() };
    const drawImage = vi.fn();
    const getImageData = vi.fn(() => ({ data: new Uint8ClampedArray([240, 230, 220, 255]) }));
    const decode = vi.fn(async () => image);
    vi.stubGlobal('createImageBitmap', decode);
    vi.stubGlobal('document', {
      createElement: () => ({
        getContext: () => ({ clearRect: vi.fn(), drawImage, getImageData }),
      }),
    });
    const sampler = createMarkerPreviewColorSampler(Promise.resolve(new Blob()));
    const region = { type: 'rectangle', x: 0.25, y: 0.1, width: 0.4, height: 0.02 } as const;
    await expect(sampler.sample(region)).resolves.toBe('#f0e6dc');
    await expect(sampler.sample({ ...region })).resolves.toBe('#f0e6dc');
    await expect(sampler.sample({ ...region, x: 0.5 })).resolves.toBe('#f0e6dc');
    expect(decode).toHaveBeenCalledTimes(1);
    expect(drawImage).toHaveBeenCalledTimes(2);
    expect(drawImage).toHaveBeenNthCalledWith(1, image, 250, 50, 400, 10, 0, 0, 64, 10);
    expect(getImageData).toHaveBeenCalledWith(0, 0, 64, 10);
    sampler.dispose();
    expect(image.close).toHaveBeenCalledTimes(1);
    await expect(sampler.sample(region)).resolves.toBeUndefined();
  });

  it('releases a bitmap that finishes decoding after the sampler is disposed', async () => {
    const image = { close: vi.fn() };
    let finishDecode!: (decoded: typeof image) => void;
    const pending = new Promise<typeof image>((resolve) => (finishDecode = resolve));
    const decode = vi.fn(() => pending);
    vi.stubGlobal('createImageBitmap', decode);
    const sampler = createMarkerPreviewColorSampler(Promise.resolve(new Blob()));
    const result = sampler.sample({ type: 'rectangle', x: 0, y: 0, width: 1, height: 1 });
    await Promise.resolve();
    expect(decode).toHaveBeenCalledTimes(1);
    sampler.dispose();
    finishDecode(image);
    await expect(result).resolves.toBeUndefined();
    expect(image.close).toHaveBeenCalledTimes(1);
  });
});
