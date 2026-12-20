// Numerical parity tool. The Web engine runs under Node, not a browser; browser
// installation, Worker/blob loading, and OCR workflow are separate Playwright tests.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unzipSync } from 'fflate';
import { defaultModelDirectory } from './model-paths.mjs';
import preprocessReference from './preprocess-reference.json' with { type: 'json' };

const directory = dirname(fileURLToPath(import.meta.url));
const root = resolve(directory, '../..'),
  args = process.argv.slice(2);
const runtimeVersion = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).dependencies[
  'onnxruntime-web'
];
assert.match(runtimeVersion, /^\d+\.\d+\.\d+$/);
function option(name, fallback) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  if (!args[index + 1] || args[index + 1].startsWith('--'))
    throw new Error(`${name} needs a value`);
  return args[index + 1];
}
const target = execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/^host: (.+)$/m)?.[1];
assert(target);
const work = resolve(option('--output', join(root, '.cache/kha-numerics')));
const modelDirectory = resolve(option('--models', defaultModelDirectory));
const packagePath = resolve(
  option('--package', join(root, 'dist/plugins', `kha-white-ocr-plugin-${target}.bfplugin`)),
);
const cargoMode = args.includes('--offline') ? '--offline' : '--locked';
await mkdir(work, { recursive: true });
const pkg = unzipSync(new Uint8Array(await readFile(packagePath)));
const model = JSON.parse(new TextDecoder().decode(pkg['model-manifest.json']));
const fixture = pkg['japanese-smoke.png'];
assert.equal(
  createHash('sha256').update(fixture).digest('hex'),
  preprocessReference.fixtureSha256,
  'Package OCR image differs from the preprocessing reference fixture',
);
const fixturePath = join(work, 'japanese-smoke.png');
await writeFile(fixturePath, fixture);
const libraryName = target.includes('apple')
  ? `libonnxruntime.${runtimeVersion}.dylib`
  : target.includes('windows')
    ? 'onnxruntime.dll'
    : `libonnxruntime.so.${runtimeVersion}`;
const nativeLibrary = resolve(option('--ort-runtime', join(work, libraryName)));
if (!args.includes('--ort-runtime')) {
  const library = pkg[`vendor/native/${target}/${libraryName}`];
  assert(library, `Package has no native ORT library for ${target}`);
  await writeFile(nativeLibrary, library);
  // Windows CPU runtime packages may include provider/shared dependency DLLs.
  for (const [name, bytes] of Object.entries(pkg))
    if (name.startsWith(`vendor/native/${target}/`) && name.endsWith('.dll'))
      await writeFile(join(work, name.split('/').at(-1)), bytes);
}
const approvedFiles = [];
for (const file of model.files) {
  const hash = createHash('sha256');
  let length = 0;
  for await (const chunk of createReadStream(join(modelDirectory, file.path))) {
    hash.update(chunk);
    length += chunk.byteLength;
  }
  const digest = hash.digest('hex');
  assert.equal(length, file.byteLength, file.path);
  assert.equal(digest, file.sha256, file.path);
  approvedFiles.push({ path: file.path, byteLength: length, sha256: digest });
}
function run(command, values) {
  execFileSync(command, values, { cwd: root, stdio: 'inherit' });
}
run('cargo', [
  'build',
  cargoMode,
  '-p',
  'bubblefish-kha-white-ocr',
  '--release',
  '--features',
  'native',
  '--target',
  target,
  '--example',
  'probe',
]);
const probe = join(
  root,
  `target/${target}/release/examples/probe${process.platform === 'win32' ? '.exe' : ''}`,
);
run(probe, [modelDirectory, fixturePath, work, nativeLibrary]);
const nativeReport = JSON.parse(await readFile(join(work, 'report.json'), 'utf8'));
assert.equal(nativeReport.passed, true);

const nativePixels = await readFile(join(work, 'preprocess.f32'));
const preprocessSha256 = createHash('sha256').update(nativePixels).digest('hex');
assert.equal(nativePixels.byteLength, preprocessReference.byteLength);
assert.equal(
  preprocessSha256,
  preprocessReference.preprocessSha256,
  'Native preprocessing differs from the frozen result of the original Rust implementation',
);

const generated = join(root, '.cache/kha-white-ocr/pkg');
const shared = await import(pathToFileURL(join(generated, 'shared.js')).href);
await shared.default({ module_or_path: await readFile(join(generated, 'shared_bg.wasm')) });
const processor = new shared.KhaProcessor(
  await readFile(join(modelDirectory, 'config.json'), 'utf8'),
  await readFile(join(modelDirectory, 'vocab.txt'), 'utf8'),
);
const pixels = processor.preprocess(fixture);
assert.equal(
  Buffer.compare(Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength), nativePixels),
  0,
  'WASM preprocessing differs from native Rust',
);
const ortDirectory = join(root, 'node_modules/onnxruntime-web/dist');
const ort = await import(pathToFileURL(join(ortDirectory, 'ort.wasm.min.mjs')).href);
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.wasm.wasmPaths = {
  mjs: pathToFileURL(join(ortDirectory, 'ort-wasm-simd-threaded.mjs')).href,
  wasm: pathToFileURL(join(ortDirectory, 'ort-wasm-simd-threaded.wasm')).href,
};
const comparisons = [];
async function compare(name, values, shape) {
  const bytes = await readFile(join(work, `${name}.f32`));
  const expected = new Float32Array(new Uint8Array(bytes).buffer);
  assert.equal(values.length, expected.length, `${name} length`);
  let maxAbsError = 0,
    sumAbsError = 0,
    outside = 0;
  for (let index = 0; index < values.length; index++) {
    assert(Number.isFinite(values[index]), `${name} contains a non-finite element`);
    const error = Math.abs(values[index] - expected[index]);
    maxAbsError = Math.max(maxAbsError, error);
    sumAbsError += error;
    if (error > 1e-4 + 1e-3 * Math.abs(expected[index])) outside++;
  }
  const result = {
    name,
    shape,
    maxAbsError,
    meanAbsError: sumAbsError / values.length,
    elementsOutsideTolerance: outside,
    passed: outside === 0,
  };
  comparisons.push(result);
  assert.equal(outside, 0, JSON.stringify(result));
}
let encoder, decoder, hidden;
try {
  encoder = await ort.InferenceSession.create(
    new Uint8Array(await readFile(join(modelDirectory, 'encoder.onnx'))),
    { executionProviders: ['wasm'], graphOptimizationLevel: 'all' },
  );
  decoder = await ort.InferenceSession.create(
    new Uint8Array(await readFile(join(modelDirectory, 'decoder.onnx'))),
    { executionProviders: ['wasm'], graphOptimizationLevel: 'all' },
  );
  const input = new ort.Tensor('float32', pixels, [1, 3, 224, 224]);
  try {
    hidden = (await encoder.run({ pixel_values: input })).encoder_hidden_states;
  } finally {
    input.dispose();
  }
  assert.deepEqual(hidden.dims, [1, 197, 768]);
  await compare('encoder', hidden.data, hidden.dims);
  for (const length of [1, 2, 8, 32, 300]) {
    const ids = new ort.Tensor('int64', new BigInt64Array(length).fill(2n), [1, length]);
    const mask = new ort.Tensor('int64', new BigInt64Array(length).fill(1n), [1, length]);
    let result;
    try {
      result = await decoder.run({
        input_ids: ids,
        encoder_hidden_states: hidden,
        attention_mask: mask,
      });
      assert.deepEqual(result.logits.dims, [1, length, 6144]);
      await compare(`decoder-${length}`, result.logits.data, result.logits.dims);
    } finally {
      ids.dispose();
      mask.dispose();
      for (const value of Object.values(result ?? {})) value.dispose();
    }
  }
  const tokens = [2];
  for (let step = 0; step < 300; step++) {
    const ids = new ort.Tensor('int64', BigInt64Array.from(tokens.map(BigInt)), [1, tokens.length]);
    const mask = new ort.Tensor('int64', new BigInt64Array(tokens.length).fill(1n), [
      1,
      tokens.length,
    ]);
    let result, next;
    try {
      result = await decoder.run({
        input_ids: ids,
        encoder_hidden_states: hidden,
        attention_mask: mask,
      });
      const logits = result.logits.data;
      next = shared.argmax(logits.subarray(logits.length - 6144));
    } finally {
      ids.dispose();
      mask.dispose();
      for (const value of Object.values(result ?? {})) value.dispose();
    }
    tokens.push(next);
    if (next === 3) break;
  }
  assert.deepEqual(tokens, nativeReport.tokenIds);
  const text = processor.decode(Int32Array.from(tokens.slice(1)));
  assert.equal(text, '今日はいい天気ですね。');
  const report = {
    passed: true,
    backend: 'node-onnxruntime-web-wasm',
    browserVerification: false,
    runtimeVersion,
    numThreads: 1,
    models: approvedFiles,
    legacySourceSha256: preprocessReference.sourceSha256,
    preprocessByteExact: true,
    preprocessSha256,
    atol: 1e-4,
    rtol: 1e-3,
    comparisons,
    text,
    tokenIds: tokens,
  };
  await writeFile(join(work, 'web-comparison.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
} finally {
  hidden?.dispose();
  await decoder?.release();
  await encoder?.release();
  processor.free();
}
