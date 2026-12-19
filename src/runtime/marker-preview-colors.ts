import type { Geometry } from '../generated/core';
import { cropRegion } from './crop-region';

const sampleSize = 64;
const colorCacheLimit = 512;
type Rectangle = Extract<Geometry, { type: 'rectangle' }>;

function hexColor(...channels: number[]) {
  return `#${channels.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
}

export function dominantMarkerBackground(pixels: Uint8ClampedArray): string | undefined {
  type Bucket = { count: number; red: number; green: number; blue: number };
  const histogram = new Map<number, Bucket>();
  for (let index = 0; index + 3 < pixels.length; index += 4) {
    if (pixels[index + 3] < 128) continue;
    const red = pixels[index],
      green = pixels[index + 1],
      blue = pixels[index + 2];
    const key = ((red >> 3) << 10) | ((green >> 3) << 5) | (blue >> 3);
    let bucket = histogram.get(key);
    if (!bucket) histogram.set(key, (bucket = { count: 0, red: 0, green: 0, blue: 0 }));
    bucket.count++;
    bucket.red += red;
    bucket.green += green;
    bucket.blue += blue;
  }

  let winner: Bucket | undefined;
  let winningKey = Infinity;
  for (const [key, bucket] of histogram) {
    if (
      !winner ||
      bucket.count > winner.count ||
      (bucket.count === winner.count && key < winningKey)
    ) {
      winner = bucket;
      winningKey = key;
    }
  }
  if (winner)
    return hexColor(
      winner.red / winner.count,
      winner.green / winner.count,
      winner.blue / winner.count,
    );
}

export function createMarkerPreviewColorSampler(file: Promise<Blob>) {
  let disposed = false;
  let bitmap: ImageBitmap | undefined;
  let context: CanvasRenderingContext2D | null | undefined;
  const colors = new Map<string, string | undefined>();
  const decoded = file
    .then((blob) => (disposed ? undefined : createImageBitmap(blob)))
    .then((image) => {
      if (disposed) image?.close();
      else bitmap = image;
      return bitmap;
    })
    .catch(() => undefined);

  return {
    async sample(geometry: Rectangle) {
      const image = await decoded;
      if (disposed || !image) return;
      const { x, y, width, height } = cropRegion(geometry, image.width, image.height);
      const key = `${x},${y},${width},${height}`;
      if (colors.has(key)) {
        const cached = colors.get(key);
        colors.delete(key);
        colors.set(key, cached);
        return cached;
      }

      let color: string | undefined;
      try {
        if (context === undefined) {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = sampleSize;
          context = canvas.getContext('2d', { willReadFrequently: true });
          if (context) context.imageSmoothingEnabled = false;
        }
        if (context) {
          const w = Math.min(width, sampleSize),
            h = Math.min(height, sampleSize);
          context.clearRect(0, 0, w, h);
          context.drawImage(image, x, y, width, height, 0, 0, w, h);
          color = dominantMarkerBackground(context.getImageData(0, 0, w, h).data);
        }
      } catch {
        // The configured color is used if pixel data is unavailable.
      }
      colors.set(key, color);
      if (colors.size > colorCacheLimit) colors.delete(colors.keys().next().value!);
      return color;
    },
    dispose() {
      disposed = true;
      bitmap?.close();
      bitmap = undefined;
      context = undefined;
      colors.clear();
    },
  };
}

function luminance(color: string) {
  const hex = color.slice(1);
  const rgb = hex.length === 3 ? Array.from(hex, (digit) => digit + digit).join('') : hex;
  const linear = (channel: number) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  const value = (index: number) => linear(parseInt(rgb.slice(index, index + 2), 16) / 255);
  return 0.2126 * value(0) + 0.7152 * value(2) + 0.0722 * value(4);
}

export function markerPreviewForeground(foreground: string, background: string) {
  const fg = luminance(foreground),
    bg = luminance(background);
  if ((Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) >= 4.5) return foreground;
  return (bg + 0.05) / 0.05 >= 1.05 / (bg + 0.05) ? '#000000' : '#ffffff';
}
