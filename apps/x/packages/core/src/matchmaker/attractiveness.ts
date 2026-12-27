// 2026-12-27: photo ratings, CLIP embeddings and the trained rating model, all
// local. Photos come from saved candidates (never the site's blurred ones) and
// from files the user adds for rating.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  MatchmakerEmbeddingSchema,
  MatchmakerRatingModelSchema,
  MatchmakerRatingSchema,
  predictMatchmakerRating,
  type MatchmakerRatingModel,
  type MatchmakerRatingSample,
} from '@x/shared/dist/matchmaker-attractiveness.js';
import { WorkDir } from '../config/config.js';
import { loadMatchmakerCandidateStore } from './candidates.js';

const STORE_PATH = path.join(WorkDir, 'config', 'matchmaker-attractiveness.json');
const CANDIDATE_DIR = path.join(WorkDir, 'config', 'matchmaker-candidate-photos');
const ADDED_DIR = path.join(WorkDir, 'config', 'matchmaker-rating-photos');
const MIME: Record<string, string> = { '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };

const StoreSchema = z.object({
  ratings: z.record(z.string(), MatchmakerRatingSchema),
  embeddings: z.record(z.string(), MatchmakerEmbeddingSchema),
  model: MatchmakerRatingModelSchema.nullable(),
  // Added file name -> person, for files that are not each a different person.
  groups: z.record(z.string(), z.string()).default({}),
  // Candidate photos taken out of rating; the profile keeps the file.
  excluded: z.array(z.string()).default([]),
});
type Store = z.infer<typeof StoreSchema>;

// Photo ids are file names; `group` is the person.
interface Photo { id: string; file: string; candidateId: string | null; group: string }

// Parsing and validating hundreds of embeddings blocks the main process, so the
// parsed store is reused until the file changes. Callers may edit the records
// they get back; the vectors are only ever replaced.
let cache: { stamp: string; store: Store } | null = null;

const stampOf = () => {
  const { mtimeMs, size, ino } = fs.statSync(STORE_PATH);
  return `${mtimeMs}:${size}:${ino}`;
};

const copy = (store: Store): Store => ({
  ratings: { ...store.ratings },
  embeddings: { ...store.embeddings },
  model: store.model,
  groups: { ...store.groups },
  excluded: [...store.excluded],
});

function read(): Store {
  try {
    const stamp = stampOf();
    if (cache?.stamp !== stamp) cache = { stamp, store: StoreSchema.parse(JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'))) };
    return copy(cache.store);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ratings: {}, embeddings: {}, model: null, groups: {}, excluded: [] };
    throw error;
  }
}

function write(store: Store): void {
  fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true, mode: 0o700 });
  const temp = `${STORE_PATH}.${randomUUID()}.tmp`;
  const valid = StoreSchema.parse(store);
  fs.writeFileSync(temp, JSON.stringify(valid), { mode: 0o600 });
  fs.renameSync(temp, STORE_PATH);
  cache = { stamp: stampOf(), store: valid };
}

function listPhotos(store: Store = read()): Photo[] {
  const candidatePhotos = loadMatchmakerCandidateStore().candidates.flatMap((candidate) =>
    (candidate.photoPaths ?? [])
      .map((photoPath) => path.basename(photoPath))
      .filter((name) => name.startsWith(candidate.id) && !name.includes('-blur.'))
      .map((name) => ({ id: name, file: path.join(CANDIDATE_DIR, name), candidateId: candidate.id, group: candidate.id })));
  const added = (fs.existsSync(ADDED_DIR) ? fs.readdirSync(ADDED_DIR) : [])
    .filter((name) => MIME[path.extname(name)])
    .map((name) => ({ id: name, file: path.join(ADDED_DIR, name), candidateId: null, group: store.groups[name] ?? name }));
  // Ordered by hash so one person's photos are not rated back to back.
  const order = (id: string) => createHash('sha256').update(id).digest('hex');
  return [...candidatePhotos, ...added].filter((photo) => !store.excluded.includes(photo.id) && fs.existsSync(photo.file))
    .sort((a, b) => order(a.id).localeCompare(order(b.id)));
}

function findPhoto(id: string): Photo {
  const photo = listPhotos().find((item) => item.id === id);
  if (!photo) throw new Error('That photo is no longer saved.');
  return photo;
}

export function getMatchmakerRatingState() {
  const store = read();
  const photos = listPhotos(store);
  const candidates = loadMatchmakerCandidateStore().candidates;
  const average = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  const scores = candidates.flatMap((candidate) => {
    const own = photos.filter((photo) => photo.candidateId === candidate.id);
    const model = store.model;
    const predicted = model
      ? average(own.flatMap((photo) => store.embeddings[photo.id] ? [predictMatchmakerRating(model, store.embeddings[photo.id])] : []))
      : null;
    const rated = average(own.flatMap((photo) => store.ratings[photo.id] ?? []));
    if (predicted === null && rated === null) return [];
    return [{ candidateId: candidate.id, name: candidate.displayName ?? candidate.source.label, predicted, rated }];
  }).sort((a, b) => (b.rated ?? b.predicted ?? 0) - (a.rated ?? a.predicted ?? 0));
  return {
    photos: photos.map((photo) => ({
      id: photo.id,
      rating: store.ratings[photo.id] ?? null,
      embedded: Boolean(store.embeddings[photo.id]),
    })),
    scores,
    model: store.model && {
      trainedAt: store.model.trainedAt,
      ratedCount: store.model.ratedCount,
      error: store.model.error,
      baselineError: store.model.baselineError,
    },
  };
}

export function loadMatchmakerRatingPhoto(id: string): { file: string; bytes: Uint8Array; mimeType: string } {
  const { file } = findPhoto(id);
  return { file, bytes: new Uint8Array(fs.readFileSync(file)), mimeType: MIME[path.extname(file)] };
}

export function setMatchmakerPhotoRating(id: string, rating: number | null): void {
  findPhoto(id);
  const store = read();
  if (rating === null) delete store.ratings[id];
  else store.ratings[id] = MatchmakerRatingSchema.parse(rating);
  write(store);
}

// Named by content, so adding the same file twice stores it once. `onePerson`
// says the selected files all show the same person. Returns the new photo ids.
export function addMatchmakerRatingPhotos(files: string[], onePerson = false): string[] {
  fs.mkdirSync(ADDED_DIR, { recursive: true, mode: 0o700 });
  const added: string[] = [];
  const selected: string[] = [];
  // Read everything first, so one unreadable file leaves nothing half imported.
  const readable = files
    .filter((file) => MIME[path.extname(file).toLowerCase()])
    .map((file) => ({ extension: path.extname(file).toLowerCase(), bytes: fs.readFileSync(file) }));
  for (const { extension, bytes } of readable) {
    const id = `added-${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}${extension}`;
    selected.push(id);
    const target = path.join(ADDED_DIR, id);
    if (fs.existsSync(target)) continue;
    fs.writeFileSync(target, bytes, { mode: 0o600 });
    added.push(id);
  }
  if (onePerson && selected.length) {
    const store = read();
    // Files already grouped bring the rest of their group with them.
    const merged = new Set(selected.map((id) => store.groups[id]).filter(Boolean));
    const person = `person-${randomUUID()}`;
    for (const [id, group] of Object.entries(store.groups)) if (merged.has(group)) store.groups[id] = person;
    for (const id of selected) store.groups[id] = person;
    write(store);
  }
  return added;
}

// An added file is deleted; a profile's photo is only left out of rating.
export function removeMatchmakerRatingPhoto(id: string): void {
  const photo = findPhoto(id);
  const store = read();
  delete store.ratings[id];
  delete store.embeddings[id];
  delete store.groups[id];
  if (photo.candidateId) store.excluded.push(id);
  write(store);
  if (!photo.candidateId) fs.rmSync(photo.file, { force: true });
}

export function saveMatchmakerPhotoEmbedding(id: string, vector: number[]): void {
  // A photo can be deleted while it is being read; that must not end training.
  if (!listPhotos().some((photo) => photo.id === id)) return;
  const store = read();
  store.embeddings[id] = MatchmakerEmbeddingSchema.parse(vector);
  write(store);
}

// Fitting happens in the app window's worker, so the main process only hands out
// the data and stores the result.
export function getMatchmakerRatingSamples(): MatchmakerRatingSample[] {
  const store = read();
  return listPhotos(store).flatMap((photo) => store.ratings[photo.id] && store.embeddings[photo.id]
    ? [{ vector: store.embeddings[photo.id], rating: store.ratings[photo.id], group: photo.group }]
    : []);
}

export function saveMatchmakerRatingModel(model: MatchmakerRatingModel): void {
  const store = read();
  // Forget photos that are gone, such as those of a deleted candidate.
  const present = new Set(listPhotos(store).map((photo) => photo.id));
  for (const record of [store.ratings, store.embeddings, store.groups]) {
    for (const id of Object.keys(record)) if (!present.has(id)) delete record[id];
  }
  store.model = MatchmakerRatingModelSchema.parse(model);
  write(store);
}
