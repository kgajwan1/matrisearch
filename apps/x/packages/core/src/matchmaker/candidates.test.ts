import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rowboat-matchmaker-candidates-test-'));
  process.env.ROWBOAT_WORKDIR = tmpDir;
  vi.resetModules();
  vi.doMock('../knowledge/version_history.js', () => ({
    commitAll: vi.fn(async () => undefined),
    initRepo: vi.fn(async () => undefined),
  }));
  vi.doMock('../knowledge/deprecate_today_note.js', () => ({
    deprecateTodayNote: vi.fn(async () => undefined),
  }));
});

afterEach(async () => {
  delete process.env.ROWBOAT_WORKDIR;
  vi.doUnmock('../knowledge/version_history.js');
  vi.doUnmock('../knowledge/deprecate_today_note.js');
  vi.resetModules();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function loadCandidates() {
  return import('./candidates.js');
}

describe('matchmaker candidate store', () => {
  it('adds photos on re-import only when none were saved', async () => {
    const candidates = await loadCandidates();
    const source = { kind: 'shaadi' as const, label: 'Shaadi', reference: 'https://www.shaadi.com/profile?profileid=ABC123456' };
    const old = candidates.createMatchmakerCandidate({ originalProfile: 'Old text', source });
    const reimport = (expectedCandidate: typeof old, byte: number) => candidates.reimportMatchmakerCandidateProfile({
      expectedCandidate, source, profileText: 'New text', screenshot: new Uint8Array([9]),
      photos: [{ bytes: new Uint8Array([byte]), extension: 'jpg', blurred: false }],
    }).candidate;

    reimport(reimport(old, 1), 2);

    expect(candidates.loadMatchmakerCandidatePhotos(old.id).map((photo) => photo.bytes)).toEqual([new Uint8Array([1])]);
  });

  it('re-imports evidence, keeping the old text and screenshot as history', async () => {
    const candidates = await loadCandidates();
    const source = { kind: 'jeevansathi' as const, label: 'Share link', reference: 'jeevansathi-share:TEST1234' };
    const old = candidates.createMatchmakerCandidate({ originalProfile: 'Old text', source, screenshot: new Uint8Array([1]), displayName: 'Misread' });
    const input = { expectedCandidate: old, source, profileText: 'New text', screenshot: new Uint8Array([2]), displayName: 'Correct' };

    const { candidate } = candidates.reimportMatchmakerCandidateProfile(input);

    expect(candidate).toMatchObject({ displayName: 'Correct', originalProfile: 'New text', evidenceRevision: 2, sourceHistory: [{ originalProfile: 'Old text', evidenceRevision: 1 }] });
    expect(candidates.loadMatchmakerCandidateScreenshot(old.id)).toEqual(new Uint8Array([2]));
    expect(candidates.loadMatchmakerCandidateScreenshot(old.id, 1)).toEqual(new Uint8Array([1]));
    expect(() => candidates.reimportMatchmakerCandidateProfile(input)).toThrow('changed during import');
  });

  it('keeps sourced evidence, corrections, and assessment revisions', async () => {
    const candidates = await loadCandidates();
    const candidate = candidates.createMatchmakerCandidate({
      originalProfile: 'Based in Seattle and enjoys hiking.',
      source: { kind: 'manual', label: 'User entry' },
      facts: [{ id: 'location', label: 'Location', value: 'Seattle', sourceExcerpt: 'Based in Seattle' }],
      unansweredQuestions: [{ id: 'relocation', question: 'Would they relocate?' }],
    });
    const firstAssessment = candidates.saveMatchmakerCandidateAssessment(candidate.id, 'preferences-0', {
      score: 92,
      summary: 'Strong alignment with the current criteria.',
    });

    candidates.correctMatchmakerCandidateFact(candidate.id, 'location', 'Portland');
    const nextAssessment = candidates.saveMatchmakerCandidateAssessment(candidate.id, 'preferences-0', {
      score: 74,
      summary: 'Location evidence was corrected.',
    });

    expect(firstAssessment).toMatchObject({ evidenceRevision: 1, score: 92 });
    expect(nextAssessment).toMatchObject({ evidenceRevision: 2, score: 74 });
    expect(candidates.loadMatchmakerCandidateStore()).toMatchObject({
      candidates: [{
        originalProfile: 'Based in Seattle and enjoys hiking.',
        source: { kind: 'manual', label: 'User entry' },
        evidenceRevision: 2,
        facts: [{ id: 'location', value: 'Portland', sourceExcerpt: 'Based in Seattle' }],
        unansweredQuestions: [{ question: 'Would they relocate?' }],
        evidenceRevisions: [
          { revision: 1, facts: [{ id: 'location', value: 'Seattle', sourceExcerpt: 'Based in Seattle' }] },
          { revision: 2, facts: [{ id: 'location', value: 'Portland', sourceExcerpt: 'Based in Seattle' }] },
        ],
        corrections: [{ factId: 'location', originalValue: 'Seattle', correctedValue: 'Portland' }],
      }],
      assessments: [
        { id: firstAssessment.id, evidenceRevision: 1, preferenceVersionId: 'preferences-0', score: 92 },
        { id: nextAssessment.id, evidenceRevision: 2, preferenceVersionId: 'preferences-0', score: 74 },
      ],
    });
  });

  it('stores review decisions and feedback separately from rescored assessments', async () => {
    const candidates = await loadCandidates();
    const candidate = candidates.createMatchmakerCandidate({
      originalProfile: 'Candidate profile',
      source: { kind: 'manual', label: 'User entry' },
    });
    candidates.saveMatchmakerCandidateAssessment(candidate.id, 'preferences-0', { score: 92, summary: 'High fit.' });
    const decision = candidates.recordMatchmakerReviewDecision(candidate.id, 'pass');
    const feedback = candidates.saveMatchmakerReviewFeedback(decision.id, 'I was not interested.');

    candidates.saveMatchmakerCandidateEvidence(candidate.id, { facts: [], unansweredQuestions: [] });
    candidates.saveMatchmakerCandidateAssessment(candidate.id, 'preferences-0', { score: 92, summary: 'Reassessed.' });

    const store = candidates.loadMatchmakerCandidateStore();
    expect(store.reviewDecisions).toEqual([decision]);
    expect(store.feedback).toEqual([feedback]);
    expect(store.assessments).toHaveLength(2);
    expect(store.assessments.map((assessment) => assessment.evidenceRevision)).toEqual([1, 2]);
  });

  it('keeps analyst findings with the evidence revision and clears them after a correction', async () => {
    const candidates = await loadCandidates();
    const candidate = candidates.createMatchmakerCandidate({
      originalProfile: 'Based in Seattle.',
      source: { kind: 'manual', label: 'User entry' },
    });
    const analysis = {
      preferenceVersionId: 'preferences-0',
      findings: [{
        criterionId: 'location',
        status: 'alignment' as const,
        explanation: 'The profile states Seattle.',
        evidenceExcerpts: ['Based in Seattle'],
      }],
    };

    candidates.saveMatchmakerCandidateEvidence(candidate.id, {
      facts: [{ id: 'location-fact', label: 'Location', value: 'Seattle', sourceExcerpt: 'Based in Seattle' }],
      unansweredQuestions: [],
      analysis,
    });
    candidates.correctMatchmakerCandidateFact(candidate.id, 'location-fact', 'Portland');

    const store = candidates.loadMatchmakerCandidateStore();
    expect(store.candidates[0].evidenceRevisions[1].analysis).toEqual(analysis);
    expect(store.candidates[0].analysis).toBeUndefined();
    expect(store.candidates[0].evidenceRevisions[2].analysis).toBeUndefined();
  });

  it('rejects assessments tied to unapproved versions and feedback without a decision', async () => {
    const candidates = await loadCandidates();
    const preferences = await import('./preferences.js');
    const candidate = candidates.createMatchmakerCandidate({
      originalProfile: 'Candidate profile',
      source: { kind: 'manual', label: 'User entry' },
    });
    const proposal = preferences.proposeMatchmakerPreferences('preferences-0', []).proposals[0];

    expect(() => candidates.saveMatchmakerCandidateAssessment(candidate.id, proposal.id, { score: 50, summary: '' }))
      .toThrow(/Approved preference version not found/);
    expect(() => candidates.saveMatchmakerReviewFeedback('missing-decision', 'Note'))
      .toThrow(/review decision not found/);
  });
});
