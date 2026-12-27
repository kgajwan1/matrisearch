// 2026-12-27: the user's own photo ratings and the small model that predicts them
// from CLIP image embeddings. Deliberately separate from compatibility scoring.
import { z } from 'zod';

export const MATCHMAKER_EMBEDDING_SIZE = 768;
export const MATCHMAKER_MIN_RATINGS = 30;
const FOLDS = 5;
const LAMBDAS = [0.01, 0.03, 0.1, 0.3, 1, 3, 10];

export const MatchmakerRatingSchema = z.number().int().min(1).max(10);
export const MatchmakerEmbeddingSchema = z.array(z.number()).length(MATCHMAKER_EMBEDDING_SIZE);
export const MatchmakerRatingModelSchema = z.object({
  trainedAt: z.string(),
  weights: MatchmakerEmbeddingSchema,
  intercept: z.number(),
  ratedCount: z.number(),
  // Both from people the model did not see while fitting or tuning, as far as
  // photos are grouped by person correctly.
  error: z.number(),
  // The error from always guessing the average rating.
  baselineError: z.number(),
});
export type MatchmakerRatingModel = z.infer<typeof MatchmakerRatingModelSchema>;

export const MatchmakerRatingStateSchema = z.object({
  photos: z.array(z.object({ id: z.string(), rating: MatchmakerRatingSchema.nullable(), embedded: z.boolean() })),
  scores: z.array(z.object({ candidateId: z.string(), name: z.string(), predicted: z.number().nullable(), rated: z.number().nullable() })),
  model: MatchmakerRatingModelSchema.omit({ weights: true, intercept: true }).nullable(),
});
export type MatchmakerRatingState = z.infer<typeof MatchmakerRatingStateSchema>;

// `group` is the person: all of one person's photos are held out together.
export const MatchmakerRatingSampleSchema = z.object({ vector: MatchmakerEmbeddingSchema, rating: MatchmakerRatingSchema, group: z.string() });
export interface MatchmakerRatingSample { vector: number[]; rating: number; group: string }

function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

// Solves (K + lambda I) x = y by Cholesky; K is a Gram matrix, so this is positive definite.
function solve(gram: ArrayLike<number>[], lambda: number, y: number[]): number[] {
  const n = y.length;
  const low = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = gram[i][j] + (i === j ? lambda : 0);
      for (let k = 0; k < j; k++) sum -= low[i][k] * low[j][k];
      low[i][j] = i === j ? Math.sqrt(sum) : sum / low[j][j];
    }
  }
  const x = [...y];
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < i; k++) x[i] -= low[i][k] * x[k];
    x[i] /= low[i][i];
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let k = i + 1; k < n; k++) x[i] -= low[k][i] * x[k];
    x[i] /= low[i][i];
  }
  return x;
}

type Gram = Float64Array[];

// Ridge regression in its dual form, fitted on the rows `train` of one shared
// Gram matrix. Centring is done on the matrix, so no fit recomputes dot products.
function fit(gram: Gram, ratings: number[], train: number[], lambda: number) {
  const rowMeans = train.map((i) => mean(train.map((j) => gram[i][j])));
  const total = mean(rowMeans);
  const average = mean(train.map((i) => ratings[i]));
  const centred = train.map((i, a) => train.map((j, b) => gram[i][j] - rowMeans[a] - rowMeans[b] + total));
  const alpha = solve(centred, lambda, train.map((i) => ratings[i] - average));
  return {
    alpha,
    average,
    predict(index: number): number {
      const own = mean(train.map((j) => gram[index][j]));
      let value = average;
      for (let b = 0; b < train.length; b++) value += alpha[b] * (gram[index][train[b]] - own - rowMeans[b] + total);
      return clampRating(value);
    },
  };
}

// Whole people go to one fold, never split across two.
function foldsByPerson(samples: MatchmakerRatingSample[], indices: number[]) {
  const groups = [...new Set(indices.map((i) => samples[i].group))].sort();
  const count = Math.min(FOLDS, groups.length);
  const foldOf = new Map(groups.map((group, index) => [group, index % count]));
  return Array.from({ length: count }, (_, fold) => ({
    train: indices.filter((i) => foldOf.get(samples[i].group) !== fold),
    test: indices.filter((i) => foldOf.get(samples[i].group) === fold),
  }));
}

function chooseLambda(gram: Gram, samples: MatchmakerRatingSample[], ratings: number[], indices: number[]): number {
  const folds = foldsByPerson(samples, indices);
  let best = { lambda: LAMBDAS[0], error: Infinity };
  for (const lambda of LAMBDAS) {
    let total = 0;
    for (const { train, test } of folds) {
      const model = fit(gram, ratings, train, lambda);
      for (const i of test) total += Math.abs(model.predict(i) - ratings[i]);
    }
    if (total < best.error) best = { lambda, error: total };
  }
  return best.lambda;
}

const clampRating = (value: number) => Math.min(10, Math.max(1, value));

export function predictMatchmakerRating(model: Pick<MatchmakerRatingModel, 'weights' | 'intercept'>, vector: number[]): number {
  return clampRating(dot(model.weights, vector) + model.intercept);
}

// Slow enough with hundreds of photos that callers run it off the UI and main threads.
export function trainMatchmakerRatingModel(samples: MatchmakerRatingSample[], trainedAt: string): MatchmakerRatingModel {
  if (samples.length < MATCHMAKER_MIN_RATINGS) {
    throw new Error(`Rate at least ${MATCHMAKER_MIN_RATINGS} photos before training (${samples.length} so far).`);
  }
  if (new Set(samples.map((s) => s.group)).size < FOLDS) throw new Error(`Rate photos of at least ${FOLDS} different people before training.`);
  if (new Set(samples.map((s) => s.rating)).size < 2) throw new Error('Every photo has the same rating, so there is nothing to learn yet.');

  const gram: Gram = samples.map(() => new Float64Array(samples.length));
  for (let i = 0; i < samples.length; i++) {
    for (let j = 0; j <= i; j++) gram[i][j] = gram[j][i] = dot(samples[i].vector, samples[j].vector);
  }
  const ratings = samples.map((s) => s.rating);
  const all = samples.map((_, i) => i);

  // Nested cross-validation: each held-out set of people is scored by a model
  // whose strength was chosen without them.
  let error = 0;
  let baselineError = 0;
  for (const { train, test } of foldsByPerson(samples, all)) {
    const model = fit(gram, ratings, train, chooseLambda(gram, samples, ratings, train));
    for (const i of test) {
      error += Math.abs(model.predict(i) - ratings[i]);
      baselineError += Math.abs(model.average - ratings[i]);
    }
  }

  // The model that is kept learns from every rating.
  const final = fit(gram, ratings, all, chooseLambda(gram, samples, ratings, all));
  const size = samples[0].vector.length;
  const centre = Array.from({ length: size }, (_, d) => mean(samples.map((s) => s.vector[d])));
  const weights = Array.from({ length: size }, (_, d) =>
    samples.reduce((sum, sample, i) => sum + final.alpha[i] * (sample.vector[d] - centre[d]), 0));
  return {
    trainedAt,
    weights,
    intercept: final.average - dot(weights, centre),
    ratedCount: samples.length,
    error: error / samples.length,
    baselineError: baselineError / samples.length,
  };
}

// Normalised to the image (0..1), origin top-left.
export interface MatchmakerFaceBox { x: number; y: number; width: number; height: number }

// The square CLIP sees: face and upper body around the largest face, so the
// background counts for less. Without a face it keeps the top of the frame,
// where heads usually are.
export function matchmakerPhotoCrop(width: number, height: number, faces: MatchmakerFaceBox[]): { x: number; y: number; size: number } {
  const short = Math.min(width, height);
  const face = [...faces].sort((a, b) => b.width * b.height - a.width * a.height)[0];
  if (!face) return { x: Math.round((width - short) / 2), y: 0, size: short };
  const size = Math.round(Math.min(short, Math.max(face.width * width, face.height * height) * 2.5));
  const clamp = (value: number, max: number) => Math.round(Math.min(Math.max(value, 0), max));
  const centreX = (face.x + face.width / 2) * width;
  const top = face.y * height - size * 0.2;
  return { x: clamp(centreX - size / 2, width - size), y: clamp(top, height - size), size };
}
