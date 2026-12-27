// 2026-12-27: CLIP ViT-L/14 image embeddings for the photo rating model. Runs in
// a worker inside the app; photos never leave the machine. Only the model file
// is downloaded (once), pinned to a revision and checked against its hash.
import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import { matchmakerPhotoCrop, type MatchmakerFaceBox } from '@x/shared/dist/matchmaker-attractiveness.js';

const MODEL_URL = 'https://huggingface.co/Xenova/clip-vit-large-patch14/resolve/c307790166907339eed5a9a53a249af534102536/onnx/vision_model_quantized.onnx';
const MODEL_SHA256 = '9a658de8944a2001719beabf6c5030cfe7b3dc80e85983f69fc648d6b4d7ec0f';
const MODEL_BYTES = 307001500;
const CACHE = 'matchmaker-clip';
const SIZE = 224;
const MEAN = [0.48145466, 0.4578275, 0.40821073];
const STD = [0.26862954, 0.26130258, 0.27577711];

export type ClipRequest = { id: number; dataUrl: string; faces: MatchmakerFaceBox[] };
export type ClipResponse =
  | { type: 'download'; percent: number }
  | { type: 'vector'; id: number; vector: number[] }
  // This one photo cannot be decoded; the others can still be read.
  | { type: 'bad-photo'; id: number }
  | { type: 'error'; id: number; message: string };

const post = (message: ClipResponse) => self.postMessage(message);

async function modelBytes(): Promise<ArrayBuffer> {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(MODEL_URL);
  if (cached) return cached.arrayBuffer();
  const response = await fetch(MODEL_URL);
  if (!response.ok || !response.body) throw new Error(`Could not download the CLIP model (HTTP ${response.status}).`);
  const bytes = new Uint8Array(MODEL_BYTES);
  const reader = response.body.getReader();
  let received = 0;
  let shown = -1;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (received + value.length > MODEL_BYTES) throw new Error('The CLIP model download was larger than expected.');
    bytes.set(value, received);
    received += value.length;
    const percent = Math.floor((received / MODEL_BYTES) * 100);
    if (percent !== shown) post({ type: 'download', percent: (shown = percent) });
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if ([...digest].map((b) => b.toString(16).padStart(2, '0')).join('') !== MODEL_SHA256) {
    throw new Error('The CLIP model download is incomplete or altered. Try again.');
  }
  await cache.put(MODEL_URL, new Response(bytes));
  return bytes.buffer;
}

let session: Promise<ort.InferenceSession> | null = null;
function loadSession() {
  session ??= (async () => {
    ort.env.wasm.wasmPaths = { wasm: wasmUrl };
    ort.env.wasm.numThreads = 1;
    return ort.InferenceSession.create(await modelBytes(), { executionProviders: ['wasm'] });
  })().catch((error) => {
    session = null;
    throw error;
  });
  return session;
}

async function pixels(dataUrl: string, faces: MatchmakerFaceBox[]): Promise<ort.Tensor> {
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const crop = matchmakerPhotoCrop(bitmap.width, bitmap.height, faces);
  const context = new OffscreenCanvas(SIZE, SIZE).getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, crop.x, crop.y, crop.size, crop.size, 0, 0, SIZE, SIZE);
  bitmap.close();
  const { data } = context.getImageData(0, 0, SIZE, SIZE);
  const input = new Float32Array(3 * SIZE * SIZE);
  for (let i = 0; i < SIZE * SIZE; i++) {
    for (let c = 0; c < 3; c++) input[c * SIZE * SIZE + i] = (data[i * 4 + c] / 255 - MEAN[c]) / STD[c];
  }
  return new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]);
}

self.onmessage = async ({ data }: MessageEvent<ClipRequest>) => {
  try {
    const model = await loadSession();
    let input: ort.Tensor;
    try {
      input = await pixels(data.dataUrl, data.faces);
    } catch {
      post({ type: 'bad-photo', id: data.id });
      return;
    }
    const output = await model.run({ pixel_values: input });
    const embedding = output.image_embeds.data as Float32Array;
    const length = Math.hypot(...embedding);
    post({ type: 'vector', id: data.id, vector: Array.from(embedding, (v) => v / length) });
  } catch (error) {
    post({ type: 'error', id: data.id, message: error instanceof Error ? error.message : String(error) });
  }
};
