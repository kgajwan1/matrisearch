import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  MatchmakerCandidateAssessmentSchema,
  MatchmakerCandidateAnalysisSchema,
  MatchmakerCandidateFactSchema,
  MatchmakerCandidateQuestionSchema,
  MatchmakerCandidateSchema,
  MatchmakerCandidateSourceSchema,
  MatchmakerCandidateStoreSchema,
  MatchmakerReviewDecisionSchema,
  MatchmakerReviewFeedbackSchema,
  type MatchmakerCandidate,
  type MatchmakerCandidateAssessment,
  type MatchmakerCandidateFact,
  type MatchmakerCandidateQuestion,
  type MatchmakerCandidateSource,
  type MatchmakerCandidateStore,
  type MatchmakerReviewDecision,
  type MatchmakerReviewFeedback,
} from '@x/shared/dist/matchmaker.js';
import { WorkDir } from '../config/config.js';
import { loadMatchmakerPreferenceState } from './preferences.js';

const STORE_PATH = path.join(WorkDir, 'config', 'matchmaker-candidates.json');
const SCREENSHOT_RELATIVE_DIR = path.join('config', 'matchmaker-candidate-screenshots');
const PHOTO_RELATIVE_DIR = path.join('config', 'matchmaker-candidate-photos');
const PHOTO_MIME = { webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png' } as const;
export type MatchmakerPhotoExtension = keyof typeof PHOTO_MIME;
export interface MatchmakerCandidatePhotoInput { bytes: Uint8Array; extension: MatchmakerPhotoExtension; blurred: boolean }
const EMPTY_STORE: MatchmakerCandidateStore = {
  schemaVersion: 1,
  candidates: [],
  assessments: [],
  reviewDecisions: [],
  feedback: [],
};

function parseStore(value: unknown): MatchmakerCandidateStore {
  const store = MatchmakerCandidateStoreSchema.parse(value);
  const candidatesById = new Map(store.candidates.map((candidate) => [candidate.id, candidate]));
  const decisionIds = new Set(store.reviewDecisions.map((decision) => decision.id));
  for (const candidate of store.candidates) {
    const latestRevision = candidate.evidenceRevisions[candidate.evidenceRevisions.length - 1];
    if (latestRevision.revision !== candidate.evidenceRevision
      || candidate.evidenceRevisions.some((revision, index) => revision.revision !== index + 1)
      || JSON.stringify(latestRevision.facts) !== JSON.stringify(candidate.facts)
      || JSON.stringify(latestRevision.unansweredQuestions) !== JSON.stringify(candidate.unansweredQuestions)
      || JSON.stringify(latestRevision.analysis) !== JSON.stringify(candidate.analysis)) {
      throw new Error(`Candidate evidence history does not end at its active revision: ${candidate.id}`);
    }
    const historicalRevisions = (candidate.sourceHistory ?? []).map((item) => item.evidenceRevision);
    if (new Set(historicalRevisions).size !== historicalRevisions.length
      || historicalRevisions.some((revision) => revision >= candidate.evidenceRevision
        || !candidate.evidenceRevisions.some((item) => item.revision === revision))) {
      throw new Error(`Candidate source history references an invalid evidence revision: ${candidate.id}`);
    }
  }
  for (const assessment of store.assessments) {
    const candidate = candidatesById.get(assessment.candidateId);
    if (!candidate) throw new Error('Candidate store contains an assessment for an unknown candidate');
    if (!candidate.evidenceRevisions.some((revision) => revision.revision === assessment.evidenceRevision)) {
      throw new Error('Candidate store contains an assessment for an unknown evidence revision');
    }
  }
  if (store.reviewDecisions.some((decision) => !candidatesById.has(decision.candidateId))) {
    throw new Error('Candidate store contains a decision for an unknown candidate');
  }
  if (store.feedback.some((feedback) => !decisionIds.has(feedback.reviewDecisionId))) {
    throw new Error('Candidate store contains feedback for an unknown review decision');
  }
  return store;
}

function readStore(): MatchmakerCandidateStore {
  try {
    return parseStore(JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return structuredClone(EMPTY_STORE);
    throw error;
  }
}

function writeStore(store: MatchmakerCandidateStore): MatchmakerCandidateStore {
  const validated = parseStore(store);
  fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true, mode: 0o700 });
  const tempPath = `${STORE_PATH}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(validated, null, 2), { mode: 0o600 });
    fs.renameSync(tempPath, STORE_PATH);
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    throw error;
  }

  return validated;
}

function writeCandidateScreenshot(screenshotPath: string, image: Uint8Array): void {
  fs.mkdirSync(path.dirname(screenshotPath), { recursive: true, mode: 0o700 });
  const tempPath = `${screenshotPath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tempPath, image, { mode: 0o600, flag: 'wx' });
    fs.renameSync(tempPath, screenshotPath);
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    throw error;
  }
}

function findCandidate(store: MatchmakerCandidateStore, candidateId: string): MatchmakerCandidate {
  const candidate = store.candidates.find((item) => item.id === candidateId);
  if (!candidate) throw new Error(`Matchmaker candidate not found: ${candidateId}`);
  return candidate;
}

export function loadMatchmakerCandidateStore(): MatchmakerCandidateStore {
  return readStore();
}

export function loadMatchmakerCandidateScreenshot(candidateId: string, sourceEvidenceRevision?: number): Uint8Array | null {
  const candidate = findCandidate(readStore(), candidateId);
  const historical = sourceEvidenceRevision === undefined ? undefined
    : candidate.sourceHistory?.find((item) => item.evidenceRevision === sourceEvidenceRevision);
  if (sourceEvidenceRevision !== undefined && !historical) throw new Error('Candidate source revision not found.');
  const screenshotPath = historical ? historical.sourceScreenshotPath : candidate.sourceScreenshotPath;
  if (!screenshotPath) return null;
  const expectedPath = path.join(SCREENSHOT_RELATIVE_DIR, `${candidate.id}.png`);
  const filename = path.basename(screenshotPath);
  const prefix = `${candidate.id}-source-`;
  const versioned = screenshotPath === path.join(SCREENSHOT_RELATIVE_DIR, filename)
    && filename.startsWith(prefix) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/i.test(filename.slice(prefix.length));
  if (screenshotPath !== expectedPath && !versioned) {
    throw new Error(`Candidate screenshot path is invalid: ${candidate.id}`);
  }
  return new Uint8Array(fs.readFileSync(path.join(WorkDir, screenshotPath)));
}

export function loadMatchmakerCandidatePhotos(candidateId: string): Array<{ bytes: Uint8Array; mimeType: string; blurred: boolean }> {
  const candidate = findCandidate(readStore(), candidateId);
  return (candidate.photoPaths ?? []).map((photoPath) => {
    // Only files this module wrote (config/matchmaker-candidate-photos/<id>-N.ext).
    const name = path.basename(photoPath);
    const match = /^[0-9a-f-]+-\d+(-blur)?\.(webp|jpg|png)$/.exec(name);
    if (!match || photoPath !== path.join(PHOTO_RELATIVE_DIR, name) || !name.startsWith(candidate.id)) {
      throw new Error(`Candidate photo path is invalid: ${candidate.id}`);
    }
    return {
      bytes: new Uint8Array(fs.readFileSync(path.join(WorkDir, photoPath))),
      mimeType: PHOTO_MIME[match[2] as MatchmakerPhotoExtension],
      blurred: Boolean(match[1]),
    };
  });
}

// Blurred placeholders are marked in the file name so the flag survives
// without widening the candidate record.
function candidatePhotoPaths(id: string, photos: MatchmakerCandidatePhotoInput[] = []): string[] {
  return photos.map((photo, index) =>
    path.join(PHOTO_RELATIVE_DIR, `${id}-${index + 1}${photo.blurred ? '-blur' : ''}.${photo.extension}`));
}

export function createMatchmakerCandidate(input: {
  originalProfile: string;
  source: MatchmakerCandidateSource;
  displayName?: string;
  screenshot?: Uint8Array;
  photos?: MatchmakerCandidatePhotoInput[];
  facts?: MatchmakerCandidateFact[];
  unansweredQuestions?: MatchmakerCandidateQuestion[];
}): MatchmakerCandidate {
  const now = new Date().toISOString();
  const id = randomUUID();
  const sourceScreenshotPath = input.screenshot
    ? path.join(SCREENSHOT_RELATIVE_DIR, `${id}.png`)
    : undefined;
  const photoPaths = candidatePhotoPaths(id, input.photos);
  const candidate = MatchmakerCandidateSchema.parse({
    id,
    createdAt: now,
    updatedAt: now,
    originalProfile: input.originalProfile,
    source: MatchmakerCandidateSourceSchema.parse(input.source),
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(sourceScreenshotPath ? { sourceScreenshotPath } : {}),
    ...(photoPaths.length ? { photoPaths } : {}),
    evidenceRevision: 1,
    facts: (input.facts ?? []).map((fact) => MatchmakerCandidateFactSchema.parse(fact)),
    unansweredQuestions: (input.unansweredQuestions ?? []).map((question) => MatchmakerCandidateQuestionSchema.parse(question)),
    evidenceRevisions: [{
      revision: 1,
      createdAt: now,
      facts: input.facts ?? [],
      unansweredQuestions: input.unansweredQuestions ?? [],
    }],
    corrections: [],
  });
  const store = readStore();
  if (sourceScreenshotPath && input.screenshot) {
    writeCandidateScreenshot(path.join(WorkDir, sourceScreenshotPath), input.screenshot);
  }
  (input.photos ?? []).forEach((photo, index) => {
    const file = path.join(WorkDir, photoPaths[index]);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, photo.bytes);
  });
  store.candidates.push(candidate);
  try {
    writeStore(store);
  } catch (error) {
    if (sourceScreenshotPath) fs.rmSync(path.join(WorkDir, sourceScreenshotPath), { force: true });
    for (const photoPath of photoPaths) fs.rmSync(path.join(WorkDir, photoPath), { force: true });
    throw error;
  }
  return candidate;
}

export function saveMatchmakerCandidateEvidence(
  candidateId: string,
  input: {
    facts: MatchmakerCandidateFact[];
    unansweredQuestions: MatchmakerCandidateQuestion[];
    analysis?: MatchmakerCandidate['analysis'];
  },
): MatchmakerCandidateStore {
  const store = readStore();
  const candidate = findCandidate(store, candidateId);
  candidate.facts = input.facts.map((fact) => MatchmakerCandidateFactSchema.parse(fact));
  candidate.unansweredQuestions = input.unansweredQuestions.map((question) => MatchmakerCandidateQuestionSchema.parse(question));
  candidate.analysis = input.analysis === undefined ? undefined : MatchmakerCandidateAnalysisSchema.parse(input.analysis);
  candidate.evidenceRevision += 1;
  candidate.updatedAt = new Date().toISOString();
  candidate.evidenceRevisions.push({
    revision: candidate.evidenceRevision,
    createdAt: candidate.updatedAt,
    facts: structuredClone(candidate.facts),
    unansweredQuestions: structuredClone(candidate.unansweredQuestions),
    ...(candidate.analysis ? { analysis: structuredClone(candidate.analysis) } : {}),
  });
  return writeStore(store);
}

// Name changes touch neither the original text nor the evidence history: facts
// and findings quote the original text verbatim, so that must stay as saved.
export function setMatchmakerCandidateDisplayName(candidateId: string, displayName: string): MatchmakerCandidateStore {
  const store = readStore();
  const candidate = findCandidate(store, candidateId);
  if (candidate.displayName === displayName) return store;
  candidate.displayName = displayName;
  candidate.updatedAt = new Date().toISOString();
  return writeStore(store);
}

// 2026-12-24: the user asked for a delete button (test entries and duplicate
// captures piled up). Removes the candidate with everything that points at it:
// its assessments, review decisions, feedback, screenshot and photo files. The
// store is written first so a failed file delete never leaves a dangling record.
export function deleteMatchmakerCandidate(candidateId: string): MatchmakerCandidateStore {
  const store = readStore();
  const candidate = findCandidate(store, candidateId);
  store.candidates = store.candidates.filter((item) => item.id !== candidateId);
  store.assessments = store.assessments.filter((item) => item.candidateId !== candidateId);
  const removedDecisions = new Set(store.reviewDecisions.filter((item) => item.candidateId === candidateId).map((item) => item.id));
  store.reviewDecisions = store.reviewDecisions.filter((item) => item.candidateId !== candidateId);
  store.feedback = store.feedback.filter((item) => !removedDecisions.has(item.reviewDecisionId));
  const written = writeStore(store);
  const files = [...new Set([candidate.sourceScreenshotPath, ...(candidate.sourceHistory ?? []).map((item) => item.sourceScreenshotPath), ...(candidate.photoPaths ?? [])].filter((item): item is string => Boolean(item)))];
  for (const relative of files) {
    // Only ever delete inside the two Matchmaker folders, whatever the record says.
    const full = path.resolve(WorkDir, relative);
    const allowed = [SCREENSHOT_RELATIVE_DIR, PHOTO_RELATIVE_DIR].some((dir) => full.startsWith(path.resolve(WorkDir, dir) + path.sep));
    if (allowed) fs.rmSync(full, { force: true });
  }
  return written;
}

// 2026-12-24: older candidates were transcribed by Gemma, which sometimes
// invented the profile (wrong names, other people's details). This swaps in text
// read from the saved screenshot. Facts and findings quote the old text, so the
// candidate gets a new, empty evidence revision (the history stays as an audit
// trail) and must be analysed again.
export function replaceMatchmakerCandidateProfile(
  candidateId: string,
  input: { profileText: string; displayName?: string },
): MatchmakerCandidateStore {
  const store = readStore();
  const candidate = findCandidate(store, candidateId);
  if (!input.profileText.trim()) throw new Error('Replacement profile text is empty');
  const now = new Date().toISOString();
  candidate.originalProfile = input.profileText;
  if (input.displayName) candidate.displayName = input.displayName;
  candidate.facts = [];
  candidate.unansweredQuestions = [];
  candidate.analysis = undefined;
  candidate.evidenceRevision += 1;
  candidate.updatedAt = now;
  candidate.evidenceRevisions.push({ revision: candidate.evidenceRevision, createdAt: now, facts: [], unansweredQuestions: [] });
  return writeStore(store);
}

export function reimportMatchmakerCandidateProfile(input: {
  expectedCandidate: MatchmakerCandidate;
  source: MatchmakerCandidateSource;
  profileText: string;
  screenshot: Uint8Array;
  displayName?: string;
  photos?: MatchmakerCandidatePhotoInput[];
}): { candidate: MatchmakerCandidate; store: MatchmakerCandidateStore } {
  const store = readStore();
  const candidate = findCandidate(store, input.expectedCandidate.id);
  if (JSON.stringify(candidate) !== JSON.stringify(input.expectedCandidate)) throw new Error('The saved candidate changed during import. Try again.');
  const source = MatchmakerCandidateSourceSchema.parse(input.source);
  if (!source.reference || source.reference !== candidate.source.reference) throw new Error('The imported profile does not match the saved candidate.');
  if (!input.profileText.trim() || input.screenshot.byteLength === 0) throw new Error('The imported profile or screenshot is empty.');

  const now = new Date().toISOString();
  const screenshotPath = path.join(SCREENSHOT_RELATIVE_DIR, `${candidate.id}-source-${randomUUID()}.png`);
  candidate.sourceHistory = [...(candidate.sourceHistory ?? []), {
    archivedAt: now,
    evidenceRevision: candidate.evidenceRevision,
    originalProfile: candidate.originalProfile,
    source: candidate.source,
    ...(candidate.sourceScreenshotPath ? { sourceScreenshotPath: candidate.sourceScreenshotPath } : {}),
  }];
  candidate.originalProfile = input.profileText;
  candidate.source = source;
  candidate.sourceScreenshotPath = screenshotPath;
  if (input.displayName) candidate.displayName = input.displayName;
  candidate.facts = [];
  candidate.unansweredQuestions = [];
  candidate.analysis = undefined;
  candidate.evidenceRevision += 1;
  candidate.updatedAt = now;
  candidate.evidenceRevisions.push({ revision: candidate.evidenceRevision, createdAt: now, facts: [], unansweredQuestions: [] });
  // 2026-12-27: history keeps no photos, so a re-import only fills a gap and never replaces them.
  const photos = candidate.photoPaths?.length ? [] : input.photos ?? [];
  const photoPaths = candidatePhotoPaths(candidate.id, photos);
  if (photoPaths.length) candidate.photoPaths = photoPaths;
  writeCandidateScreenshot(path.join(WorkDir, screenshotPath), input.screenshot);
  photos.forEach((photo, index) => {
    const file = path.join(WorkDir, photoPaths[index]);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, photo.bytes);
  });
  try {
    const written = writeStore(store);
    return { candidate: findCandidate(written, candidate.id), store: written };
  } catch (error) {
    for (const file of [screenshotPath, ...photoPaths]) fs.rmSync(path.join(WorkDir, file), { force: true });
    throw error;
  }
}

export function correctMatchmakerCandidateFact(
  candidateId: string,
  factId: string,
  correctedValue: string,
): MatchmakerCandidateStore {
  const store = readStore();
  const candidate = findCandidate(store, candidateId);
  const fact = candidate.facts.find((item) => item.id === factId);
  if (!fact) throw new Error(`Matchmaker candidate fact not found: ${factId}`);
  if (fact.value === correctedValue) throw new Error('Candidate fact correction must change the value');

  candidate.corrections.push({
    id: randomUUID(),
    factId,
    originalValue: fact.value,
    correctedValue,
    createdAt: new Date().toISOString(),
  });
  fact.value = correctedValue;
  candidate.analysis = undefined;
  candidate.evidenceRevision += 1;
  candidate.updatedAt = new Date().toISOString();
  candidate.evidenceRevisions.push({
    revision: candidate.evidenceRevision,
    createdAt: candidate.updatedAt,
    facts: structuredClone(candidate.facts),
    unansweredQuestions: structuredClone(candidate.unansweredQuestions),
  });
  return writeStore(store);
}

export function saveMatchmakerCandidateAssessment(
  candidateId: string,
  preferenceVersionId: string,
  result: Pick<MatchmakerCandidateAssessment, 'score' | 'summary'>,
): MatchmakerCandidateAssessment {
  const store = readStore();
  const candidate = findCandidate(store, candidateId);
  const preferences = loadMatchmakerPreferenceState();
  if (!preferences.approvedVersions.some((version) => version.id === preferenceVersionId)) {
    throw new Error(`Approved preference version not found: ${preferenceVersionId}`);
  }

  const assessment = MatchmakerCandidateAssessmentSchema.parse({
    id: randomUUID(),
    candidateId,
    evidenceRevision: candidate.evidenceRevision,
    preferenceVersionId,
    createdAt: new Date().toISOString(),
    ...result,
  });
  store.assessments.push(assessment);
  writeStore(store);
  return assessment;
}

export function recordMatchmakerReviewDecision(
  candidateId: string,
  decision: MatchmakerReviewDecision['decision'],
): MatchmakerReviewDecision {
  const store = readStore();
  findCandidate(store, candidateId);
  const reviewDecision = MatchmakerReviewDecisionSchema.parse({
    id: randomUUID(),
    candidateId,
    decision,
    createdAt: new Date().toISOString(),
  });
  store.reviewDecisions.push(reviewDecision);
  writeStore(store);
  return reviewDecision;
}

export function saveMatchmakerReviewFeedback(
  reviewDecisionId: string,
  note: string,
): MatchmakerReviewFeedback {
  const store = readStore();
  if (!store.reviewDecisions.some((decision) => decision.id === reviewDecisionId)) {
    throw new Error(`Matchmaker review decision not found: ${reviewDecisionId}`);
  }
  const feedback = MatchmakerReviewFeedbackSchema.parse({
    id: randomUUID(),
    reviewDecisionId,
    createdAt: new Date().toISOString(),
    note,
  });
  store.feedback.push(feedback);
  writeStore(store);
  return feedback;
}
