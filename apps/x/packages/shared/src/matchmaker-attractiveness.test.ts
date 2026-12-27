import { describe, expect, it } from 'vitest';
import { matchmakerPhotoCrop, predictMatchmakerRating, trainMatchmakerRatingModel, type MatchmakerRatingSample } from './matchmaker-attractiveness.js';

// Deterministic noise so the test never flakes.
function random(seed: number) {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

function samples(count: number): MatchmakerRatingSample[] {
  const next = random(7);
  return Array.from({ length: count }, (_, index) => {
    const vector = Array.from({ length: 16 }, () => next() - 0.5);
    return { vector, rating: Math.round(5.5 + vector[0] * 8), group: `person-${index % 40}` };
  });
}

describe('rating model', () => {
  it('learns a signal and beats guessing the average on unseen people', () => {
    const data = samples(120);
    const model = trainMatchmakerRatingModel(data, 'now');
    expect(model.error).toBeLessThan(model.baselineError / 2);
    expect(Math.abs(predictMatchmakerRating(model, data[0].vector) - data[0].rating)).toBeLessThan(1);
  });

  // Eight identical shots per person and ratings unrelated to the picture: only
  // a split that leaks a person across folds could appear to beat guessing.
  it('does not look accurate by recognising people it was trained on', () => {
    const next = random(11);
    const people = Array.from({ length: 12 }, () => ({ vector: Array.from({ length: 16 }, () => next() - 0.5), rating: 1 + Math.floor(next() * 10) }));
    const data = Array.from({ length: 96 }, (_, i) => ({ ...people[i % 12], group: `person-${i % 12}` }));
    const model = trainMatchmakerRatingModel(data, 'now');
    expect(model.error).toBeGreaterThan(model.baselineError * 0.8);
  });

  it('refuses too few ratings, one person, or identical ratings', () => {
    expect(() => trainMatchmakerRatingModel(samples(10), 'now')).toThrow(/at least 30/);
    expect(() => trainMatchmakerRatingModel(samples(40).map((s) => ({ ...s, group: 'one' })), 'now')).toThrow(/different people/);
    expect(() => trainMatchmakerRatingModel(samples(40).map((s) => ({ ...s, rating: 5 })), 'now')).toThrow(/same rating/);
  });
});

describe('photo crop', () => {
  it('keeps the top square when there is no face', () => {
    expect(matchmakerPhotoCrop(600, 900, [])).toEqual({ x: 0, y: 0, size: 600 });
  });

  it('frames the largest face and stays inside the image', () => {
    const crop = matchmakerPhotoCrop(1000, 1000, [
      { x: 0, y: 0, width: 0.05, height: 0.05 },
      { x: 0.8, y: 0.3, width: 0.2, height: 0.2 },
    ]);
    expect(crop).toEqual({ x: 500, y: 200, size: 500 });
  });
});
