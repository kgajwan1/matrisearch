// 2026-12-27: fitting takes seconds with hundreds of photos, so it runs here
// rather than on the UI thread or Electron's main process.
import { trainMatchmakerRatingModel, type MatchmakerRatingSample } from '@x/shared/dist/matchmaker-attractiveness.js';

self.onmessage = ({ data }: MessageEvent<MatchmakerRatingSample[]>) => {
  try {
    self.postMessage({ model: trainMatchmakerRatingModel(data, new Date().toISOString()) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
