import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let tmpDir: string;
let trainMatchmakerRatingModel: typeof import('@x/shared/dist/matchmaker-attractiveness.js').trainMatchmakerRatingModel;
let ratings: typeof import('./attractiveness.js');
let candidates: typeof import('./candidates.js');

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'matchmaker-ratings-'));
  vi.resetModules();
  ({ trainMatchmakerRatingModel } = await import('@x/shared/dist/matchmaker-attractiveness.js'));
  vi.doMock('../config/config.js', () => ({ WorkDir: tmpDir }));
  ratings = await import('./attractiveness.js');
  candidates = await import('./candidates.js');
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

const vector = (seed: number) => Array.from({ length: 768 }, (_, i) => Math.sin(seed * (i + 1)) / 20);

function candidate() {
  return candidates.createMatchmakerCandidate({
    originalProfile: 'profile',
    source: { kind: 'shaadi', label: 'Shaadi.com' },
    photos: [
      { bytes: new Uint8Array([1]), extension: 'webp', blurred: false },
      { bytes: new Uint8Array([2]), extension: 'jpg', blurred: true },
    ],
  });
}

describe('photo ratings', () => {
  it('offers clear candidate photos and added files, never blurred ones', async () => {
    candidate();
    const file = path.join(tmpDir, 'mine.JPG');
    await fs.writeFile(file, new Uint8Array([3]));
    expect(ratings.addMatchmakerRatingPhotos([file, file, path.join(tmpDir, 'notes.txt')])).toHaveLength(1);
    const ids = ratings.getMatchmakerRatingState().photos.map((photo) => photo.id);
    expect(ids).toHaveLength(2);
    expect(ids.some((id) => id.includes('-blur'))).toBe(false);
    expect(() => ratings.setMatchmakerPhotoRating('../../etc/passwd', 5)).toThrow();
  });

  it('keeps one person together and removes added or profile photos from rating', async () => {
    const saved = candidate();
    const files = await Promise.all([1, 2, 3].map(async (i) => {
      const file = path.join(tmpDir, `${i}.png`);
      await fs.writeFile(file, new Uint8Array([20, i]));
      return file;
    }));
    const [first] = ratings.addMatchmakerRatingPhotos(files.slice(0, 2), true);
    // Re-adding one of them with a third merges all three into one person.
    ratings.addMatchmakerRatingPhotos([files[0], files[2]], true);
    for (const photo of ratings.getMatchmakerRatingState().photos) {
      ratings.saveMatchmakerPhotoEmbedding(photo.id, vector(1));
      ratings.setMatchmakerPhotoRating(photo.id, 5);
    }
    expect(new Set(ratings.getMatchmakerRatingSamples().map((sample) => sample.group)).size).toBe(2);

    ratings.removeMatchmakerRatingPhoto(first);
    const own = ratings.getMatchmakerRatingState().photos.find((photo) => photo.id.startsWith(saved.id))!;
    ratings.removeMatchmakerRatingPhoto(own.id);
    expect(ratings.getMatchmakerRatingState().photos).toHaveLength(2);
    expect(candidates.loadMatchmakerCandidatePhotos(saved.id)).toHaveLength(2);
    await expect(fs.stat(path.join(tmpDir, 'config', 'matchmaker-rating-photos', first))).rejects.toThrow();
  });

  it('stores nothing when one selected file cannot be read, and ignores a late embedding', async () => {
    const file = path.join(tmpDir, 'ok.png');
    await fs.writeFile(file, new Uint8Array([9]));
    expect(() => ratings.addMatchmakerRatingPhotos([file, path.join(tmpDir, 'missing.png')], true)).toThrow();
    expect(ratings.getMatchmakerRatingState().photos).toEqual([]);
    expect(() => ratings.saveMatchmakerPhotoEmbedding('gone.png', vector(1))).not.toThrow();
  });

  it('trains once enough photos are rated, then scores candidates', async () => {
    const saved = candidate();
    const files = await Promise.all(Array.from({ length: 34 }, async (_, i) => {
      const file = path.join(tmpDir, `${i}.png`);
      await fs.writeFile(file, new Uint8Array([10, i]));
      return file;
    }));
    ratings.addMatchmakerRatingPhotos(files);
    expect(ratings.getMatchmakerRatingSamples()).toEqual([]);
    ratings.getMatchmakerRatingState().photos.forEach((photo, i) => {
      ratings.saveMatchmakerPhotoEmbedding(photo.id, vector(i + 1));
      ratings.setMatchmakerPhotoRating(photo.id, (i % 10) + 1);
    });
    ratings.saveMatchmakerRatingModel(trainMatchmakerRatingModel(ratings.getMatchmakerRatingSamples(), 'now'));
    const state = ratings.getMatchmakerRatingState();
    expect(state.model?.ratedCount).toBe(35);
    expect(state.scores).toEqual([expect.objectContaining({ candidateId: saved.id, predicted: expect.any(Number) })]);
    candidates.deleteMatchmakerCandidate(saved.id);
    expect(ratings.getMatchmakerRatingState().scores).toEqual([]);
  });
});
