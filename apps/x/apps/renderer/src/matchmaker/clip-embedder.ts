import type { MatchmakerFaceBox } from '@x/shared/dist/matchmaker-attractiveness.js';
import type { ClipResponse } from './clip-worker';

export class BadPhotoError extends Error {}

// One photo at a time; the worker is dropped afterwards to give its memory back.
export function createClipEmbedder(onDownload: (percent: number) => void) {
  const worker = new Worker(new URL('./clip-worker.ts', import.meta.url), { type: 'module' });
  let next = 0;
  // Listened for from the start: a worker that fails to load says so only once,
  // possibly before the first photo is sent.
  let failure: Error | undefined;
  let fail: ((error: Error) => void) | undefined;
  worker.onerror = (event) => {
    failure = new Error(event.message || 'The CLIP worker could not start.');
    fail?.(failure);
  };
  return {
    embed(dataUrl: string, faces: MatchmakerFaceBox[]): Promise<number[]> {
      const id = next++;
      return new Promise((resolve, reject) => {
        if (failure) return reject(failure);
        fail = reject;
        worker.onmessage = ({ data }: MessageEvent<ClipResponse>) => {
          if (data.type === 'download') onDownload(data.percent);
          else if (data.id !== id) return;
          else if (data.type === 'vector') resolve(data.vector);
          else if (data.type === 'bad-photo') reject(new BadPhotoError('This photo cannot be opened.'));
          else reject(new Error(data.message));
        };
        worker.postMessage({ id, dataUrl, faces });
      });
    },
    close: () => worker.terminate(),
  };
}
