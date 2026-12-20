import { fileURLToPath } from 'node:url';

export const defaultModelDirectory = fileURLToPath(
  new URL('../../.cache/kha-white-ocr/onnx_model/', import.meta.url),
);
export const defaultModelPackage = fileURLToPath(
  new URL('../../dist/models/kha-white-manga-ocr-fp32.bfmodel', import.meta.url),
);
