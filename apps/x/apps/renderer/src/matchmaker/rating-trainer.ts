import type { MatchmakerRatingModel, MatchmakerRatingSample } from '@x/shared/dist/matchmaker-attractiveness.js';

export function trainInWorker(samples: MatchmakerRatingSample[]): Promise<MatchmakerRatingModel> {
  const worker = new Worker(new URL('./rating-train-worker.ts', import.meta.url), { type: 'module' });
  return new Promise<MatchmakerRatingModel>((resolve, reject) => {
    worker.onerror = (event) => reject(new Error(event.message || 'The training worker could not start.'));
    worker.onmessage = ({ data }: MessageEvent<{ model?: MatchmakerRatingModel; error?: string }>) => {
      if (data.model) resolve(data.model);
      else reject(new Error(data.error));
    };
    worker.postMessage(samples);
  }).finally(() => worker.terminate());
}
