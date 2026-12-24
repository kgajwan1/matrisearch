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

export function loadMatchmakerCandidateScreenshot(candidateId: string): Uint8Array | null {
  const candidate = findCandidate(readStore(), candidateId);
  if (!candidate.sourceScreenshotPath) return null;
  const expectedPath = path.join(SCREENSHOT_RELATIVE_DIR, `${candidate.id}.png`);
  if (candidate.sourceScreenshotPath !== expectedPath) {
    throw new Error(`Candidate screenshot path is invalid: ${candidate.id}`);
  }
  return new Uint8Array(fs.readFileSync(path.join(WorkDir, expectedPath)));
}

export function createMatchmakerCandidate(input: {
  originalProfile: string;
  source: MatchmakerCandidateSource;
  screenshot?: Uint8Array;
  facts?: MatchmakerCandidateFact[];
  unansweredQuestions?: MatchmakerCandidateQuestion[];
}): MatchmakerCandidate {
  const now = new Date().toISOString();
  const id = randomUUID();
  const sourceScreenshotPath = input.screenshot
    ? path.join(SCREENSHOT_RELATIVE_DIR, `${id}.png`)
    : undefined;
  const candidate = MatchmakerCandidateSchema.parse({
    id,
    createdAt: now,
    updatedAt: now,
    originalProfile: input.originalProfile,
    source: MatchmakerCandidateSourceSchema.parse(input.source),
    ...(sourceScreenshotPath ? { sourceScreenshotPath } : {}),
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
  store.candidates.push(candidate);
  try {
    writeStore(store);
  } catch (error) {
    if (sourceScreenshotPath) fs.rmSync(path.join(WorkDir, sourceScreenshotPath), { force: true });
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
