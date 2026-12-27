import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  config: null as unknown,
  generated: null as unknown,
  createLanguageModel: vi.fn(() => ({})),
  generateObjectSafe: vi.fn(async () => ({ object: mocks.generated, usage: undefined })),
  directCallReasoningOptions: vi.fn(async () => ({})),
  captureLlmUsage: vi.fn(),
}));

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rowboat-matchmaker-agents-test-'));
  process.env.ROWBOAT_WORKDIR = tmpDir;
  mocks.config = {
    version: 2,
    providers: { ollama: { flavor: 'ollama', baseURL: 'http://localhost:11434' } },
    assistantModel: { provider: 'ollama', model: 'gemma3:latest' },
  };
  mocks.generated = null;
  mocks.createLanguageModel.mockClear();
  mocks.generateObjectSafe.mockClear();
  mocks.directCallReasoningOptions.mockClear();
  mocks.captureLlmUsage.mockClear();
  vi.resetModules();
  vi.doMock('../knowledge/version_history.js', () => ({
    commitAll: vi.fn(async () => undefined),
    initRepo: vi.fn(async () => undefined),
  }));
  vi.doMock('../knowledge/deprecate_today_note.js', () => ({ deprecateTodayNote: vi.fn(async () => undefined) }));
  vi.doMock('../di/container.js', () => ({ default: { resolve: () => ({ getConfig: async () => mocks.config }) } }));
  vi.doMock('../models/models.js', () => ({ createLanguageModel: mocks.createLanguageModel }));
  vi.doMock('../models/reasoning.js', () => ({ directCallReasoningOptions: mocks.directCallReasoningOptions }));
  vi.doMock('../models/structured.js', () => ({ generateObjectSafe: mocks.generateObjectSafe }));
  vi.doMock('../analytics/usage.js', () => ({ captureLlmUsage: mocks.captureLlmUsage }));
  vi.doMock('../analytics/use_case.js', () => ({ withUseCase: (_context: unknown, run: () => unknown) => run() }));
});

afterEach(async () => {
  delete process.env.ROWBOAT_WORKDIR;
  vi.doUnmock('../knowledge/version_history.js');
  vi.doUnmock('../knowledge/deprecate_today_note.js');
  vi.doUnmock('../di/container.js');
  vi.doUnmock('../models/models.js');
  vi.doUnmock('../models/reasoning.js');
  vi.doUnmock('../models/structured.js');
  vi.doUnmock('../analytics/usage.js');
  vi.doUnmock('../analytics/use_case.js');
  vi.resetModules();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function loadAgents() {
  return import('./agents.js');
}

describe('Matchmaker agents', () => {
  it('requires the selected Assistant model to be local Gemma through Ollama', async () => {
    const agents = await loadAgents();
    expect(await agents.getMatchmakerModelStatus()).toMatchObject({ ready: true, model: 'gemma3:latest' });

    mocks.config = {
      version: 2,
      providers: { ollama: { flavor: 'ollama', baseURL: 'http://192.168.1.10:11434' } },
      assistantModel: { provider: 'ollama', model: 'gemma3:latest' },
    };
    expect(await agents.getMatchmakerModelStatus()).toMatchObject({ ready: false, message: expect.stringContaining('loopback') });

    mocks.config = {
      version: 2,
      providers: { openai: { flavor: 'openai', apiKey: 'test' } },
      assistantModel: { provider: 'openai', model: 'gpt-test' },
    };
    expect(await agents.getMatchmakerModelStatus()).toMatchObject({ ready: false, message: expect.stringContaining('Ollama Gemma') });
    await expect(agents.runMatchmakerStrategist([])).resolves.toEqual({ nextCandidateId: null, comparisons: [] });
  });

  it('adds criteria and changes only explicitly selected criteria without approving them', async () => {
    const preferences = await import('./preferences.js');
    const originalCriteria = [
      { id: 'nearby', label: 'Lives nearby', kind: 'weighted' as const, weight: 2 },
      { id: 'smoking', label: 'Does not smoke', kind: 'deal-breaker' as const },
    ];
    const firstProposal = preferences.proposeMatchmakerPreferences('preferences-0', originalCriteria).proposals[0];
    preferences.approveMatchmakerPreferenceProposal(firstProposal.id);
    const activeVersion = preferences.getApprovedPreferenceVersion();
    mocks.generated = {
      additions: [{ id: 'generated-id', label: 'Enjoys hiking', kind: 'weighted', weight: 3 }],
      updates: [{ id: 'nearby', label: 'Lives nearby', kind: 'weighted', weight: 4 }],
      rationale: 'Prioritize proximity while keeping it weighted.',
      clarifyingQuestions: ['How close is nearby?'],
    };
    const agents = await loadAgents();

    const result = await agents.runMatchmakerPreferenceAnalyst('Living nearby matters more, and I like hiking.', ['nearby']);

    expect(result.proposal).toMatchObject({ status: 'proposed', baseVersionId: activeVersion.id, source: 'analyst', editableCriterionIds: ['nearby'] });
    expect(result.proposal?.criteria).toEqual([
      { id: 'nearby', label: 'Lives nearby', kind: 'weighted', weight: 4 },
      originalCriteria[1],
      { id: expect.any(String), label: 'Enjoys hiking', kind: 'weighted', weight: 3 },
    ]);
    expect(result.proposal?.criteria[2].id).not.toBe('generated-id');
    expect(result.state.approvedVersions).toHaveLength(2);
    expect(result.state.approvedVersions[1].criteria).toEqual(originalCriteria);
    expect(result.state.proposals).toHaveLength(2);
    expect(mocks.generateObjectSafe).toHaveBeenCalledOnce();
    if (!result.proposal) throw new Error('Expected an analyst proposal');
    expect(preferences.approveMatchmakerPreferenceProposal(result.proposal.id).approvedVersions.at(-1)?.criteria).toEqual(result.proposal.criteria);
  });

  it('rejects unselected edits and duplicate additions without saving a proposal', async () => {
    const preferences = await import('./preferences.js');
    const initial = preferences.proposeMatchmakerPreferences('preferences-0', [{ id: 'nearby', label: 'Lives nearby', kind: 'weighted', weight: 2 }]).proposals[0];
    preferences.approveMatchmakerPreferenceProposal(initial.id);
    const agents = await loadAgents();
    mocks.generated = {
      additions: [], updates: [{ id: 'nearby', label: 'Lives nearby', kind: 'weighted', weight: 5 }],
      rationale: 'Changed proximity.', clarifyingQuestions: [],
    };
    await expect(agents.runMatchmakerPreferenceAnalyst('Add another preference.')).rejects.toThrow(/unselected/);
    mocks.generated = {
      additions: [{ id: 'new', label: '  LIVES nearby  ', kind: 'weighted', weight: 4 }], updates: [],
      rationale: 'Add proximity.', clarifyingQuestions: [],
    };
    await expect(agents.runMatchmakerPreferenceAnalyst('Add a preference.')).rejects.toThrow(/duplicate criterion/);
    await expect(agents.runMatchmakerPreferenceAnalyst('Update it.', ['missing'])).rejects.toThrow(/current approved version/);
    expect(preferences.loadMatchmakerPreferenceState().proposals).toHaveLength(1);
    expect(preferences.getApprovedPreferenceVersion().criteria[0]).toMatchObject({ weight: 2 });
  });

  it('adds new criteria by default without replacing any approved criteria', async () => {
    const preferences = await import('./preferences.js');
    const original = [
      { id: 'location', label: 'Lives nearby', kind: 'weighted' as const, weight: 3 },
      { id: 'smoking', label: 'Does not smoke', kind: 'deal-breaker' as const },
    ];
    const initial = preferences.proposeMatchmakerPreferences('preferences-0', original).proposals[0];
    preferences.approveMatchmakerPreferenceProposal(initial.id);
    mocks.generated = {
      additions: [{ id: 'model-id', label: 'Enjoys hiking', kind: 'weighted', weight: 2 }], updates: [],
      rationale: 'Add a hobby.', clarifyingQuestions: [],
    };
    const agents = await loadAgents();
    const result = await agents.runMatchmakerPreferenceAnalyst('Add that I prefer hiking.');
    expect(result.proposal).toMatchObject({ source: 'analyst', editableCriterionIds: [] });
    expect(result.proposal?.criteria).toEqual([...original, { id: expect.any(String), label: 'Enjoys hiking', kind: 'weighted', weight: 2 }]);
    expect(preferences.getApprovedPreferenceVersion().criteria).toEqual(original);
    if (!result.proposal) throw new Error('Expected an analyst proposal');
    expect(preferences.approveMatchmakerPreferenceProposal(result.proposal.id).approvedVersions.at(-1)?.criteria).toEqual(result.proposal.criteria);
  });

  it('stores sourced analysis and refuses to save unsupported excerpts', async () => {
    const candidates = await import('./candidates.js');
    const candidate = candidates.createMatchmakerCandidate({
      originalProfile: 'Based in Seattle and enjoys hiking.',
      source: { kind: 'manual', label: 'User entry' },
    });
    mocks.generated = {
      facts: [{ label: 'Location', value: 'Seattle', sourceExcerpt: 'Based in Seattle' }],
      unansweredQuestions: ['Would they relocate?'],
      findings: [],
    };
    const agents = await loadAgents();

    const result = await agents.runMatchmakerCandidateAnalyst(candidate.id);
    expect(result.candidate.evidenceRevision).toBe(2);
    expect(result.candidate.facts[0]).toMatchObject({ label: 'Location', value: 'Seattle', sourceExcerpt: 'Based in Seattle' });
    expect(result.candidate.unansweredQuestions[0].question).toBe('Would they relocate?');

    mocks.generated = {
      facts: [{ label: 'Location', value: 'Seattle', sourceExcerpt: 'Lives in Seattle' }],
      unansweredQuestions: [],
      findings: [],
    };
    await expect(agents.runMatchmakerCandidateAnalyst(candidate.id)).rejects.toThrow(/could not verify any quotes/);
    expect(mocks.generateObjectSafe).toHaveBeenCalledTimes(2);
    expect(candidates.loadMatchmakerCandidateStore().candidates[0].evidenceRevision).toBe(2);
  });

  it('keeps a manual correction through a later analysis', async () => {
    const candidates = await import('./candidates.js');
    const candidate = candidates.createMatchmakerCandidate({
      originalProfile: 'Based in Seattle.',
      source: { kind: 'manual', label: 'User entry' },
      facts: [{ id: 'location', label: 'Location', value: 'Seattle', sourceExcerpt: 'Based in Seattle' }],
    });
    candidates.correctMatchmakerCandidateFact(candidate.id, 'location', 'Portland');
    mocks.generated = {
      facts: [{ label: 'Location', value: 'Seattle', sourceExcerpt: 'Based in Seattle' }],
      unansweredQuestions: [],
      findings: [],
    };
    const agents = await loadAgents();

    const result = await agents.runMatchmakerCandidateAnalyst(candidate.id);

    expect(result.candidate.facts).toEqual([expect.objectContaining({ label: 'Location', value: 'Portland' })]);
    expect(JSON.stringify(mocks.generateObjectSafe.mock.calls)).toContain('Location: Portland');
    expect(result.candidate.originalProfile).toBe('Based in Seattle.');
  });

  it('saves verbatim facts and findings when Gemma collapses OCR whitespace', async () => {
    const preferences = await import('./preferences.js');
    const proposal = preferences.proposeMatchmakerPreferences('preferences-0', [
      { id: 'nearby', label: 'Lives in Seattle', kind: 'weighted', weight: 2 },
    ]).proposals[0];
    preferences.approveMatchmakerPreferenceProposal(proposal.id);
    const candidates = await import('./candidates.js');
    const originalExcerpt = 'Location:\r\n  Seattle (WA).';
    const candidate = candidates.createMatchmakerCandidate({
      originalProfile: `About me\n${originalExcerpt}`,
      source: { kind: 'manual', label: 'User entry' },
    });
    mocks.generated = {
      facts: [{ label: 'Location', value: 'Seattle', sourceExcerpt: ' Location: Seattle (WA). ' }],
      unansweredQuestions: [],
      findings: [{ criterionId: 'nearby', status: 'alignment', explanation: 'Lives in Seattle.', evidenceExcerpts: ['Location: Seattle (WA).'] }],
    };
    const agents = await loadAgents();

    await agents.runMatchmakerCandidateAnalyst(candidate.id);

    const saved = candidates.loadMatchmakerCandidateStore().candidates[0];
    expect(saved.facts[0].sourceExcerpt).toBe(originalExcerpt);
    expect(saved.analysis?.findings[0].evidenceExcerpts).toEqual([originalExcerpt]);
    expect(mocks.generateObjectSafe).toHaveBeenCalledOnce();
  });

  it('keeps verifiable evidence and marks a finding with a bad quote unknown without retrying', async () => {
    const preferences = await import('./preferences.js');
    const proposal = preferences.proposeMatchmakerPreferences('preferences-0', [
      { id: 'smoker', label: 'Does not smoke', kind: 'deal-breaker' },
    ]).proposals[0];
    preferences.approveMatchmakerPreferenceProposal(proposal.id);
    const candidates = await import('./candidates.js');
    const candidate = candidates.createMatchmakerCandidate({
      originalProfile: 'Based in Seattle.',
      source: { kind: 'manual', label: 'User entry' },
    });
    mocks.generated = {
      facts: [
        { label: 'Location', value: 'Seattle', sourceExcerpt: 'Based in Seattle' },
        { label: 'Smoking', value: 'Smokes', sourceExcerpt: 'I smoke.' },
      ],
      unansweredQuestions: [],
      findings: [{ criterionId: 'smoker', status: 'contradiction', explanation: 'They smoke.', evidenceExcerpts: ['Based in Seattle', 'I smoke.'] }],
    };
    const agents = await loadAgents();

    const result = await agents.runMatchmakerCandidateAnalyst(candidate.id);

    expect(mocks.generateObjectSafe).toHaveBeenCalledOnce();
    expect(result.candidate.evidenceRevision).toBe(2);
    const saved = candidates.loadMatchmakerCandidateStore().candidates[0];
    expect(saved.facts).toEqual([expect.objectContaining({ value: 'Seattle', sourceExcerpt: 'Based in Seattle' })]);
    expect(saved.analysis).toMatchObject({ skippedEvidenceCount: 2, findings: [{ criterionId: 'smoker', status: 'unknown', evidenceExcerpts: [] }] });
  });

  it('persists an imported profile screenshot with its OCR text and source', async () => {
    const agents = await loadAgents();
    const image = new Uint8Array([1, 2, 3]);

    const result = await agents.importMatchmakerCandidateScreenshot({
      url: 'https://www.shaadi.com/profile?profileid=example',
      image,
      profileText: 'Name: Example\nLocation: Seattle',
    });

    expect(result.candidate).toMatchObject({
      originalProfile: 'Name: Example\nLocation: Seattle',
      source: {
        kind: 'shaadi',
        label: 'Shaadi.com profile screenshot',
        reference: 'https://www.shaadi.com/profile?profileid=example',
      },
    });
    const screenshotPath = result.candidate.sourceScreenshotPath;
    if (!screenshotPath) throw new Error('Expected the imported screenshot path to be saved.');
    expect(await fs.readFile(path.join(tmpDir, screenshotPath))).toEqual(Buffer.from(image));
    const candidateStore = await import('./candidates.js');
    expect(candidateStore.loadMatchmakerCandidateStore().candidates).toContainEqual(result.candidate);
    expect(candidateStore.loadMatchmakerCandidateScreenshot(result.candidate.id)).toEqual(image);
    const duplicate = await agents.importMatchmakerCandidateScreenshot({
      url: 'https://www.shaadi.com/profile?profileid=example',
      image,
      profileText: 'ignored: already saved',
    });
    expect(duplicate.candidate.id).toBe(result.candidate.id);
    expect(duplicate.candidate.originalProfile).toBe('Name: Example\nLocation: Seattle');
    await expect(agents.importMatchmakerCandidateScreenshot({ url: 'https://www.shaadi.com/login', image, profileText: 'x' }))
      .rejects.toThrow(/only supports profile pages/);
  });

  it('imports a local screenshot with a filename source reference', async () => {
    const agents = await loadAgents();
    const result = await agents.importMatchmakerCandidateProfile({
      source: { kind: 'shaadi', label: 'Shaadi.com screenshot import', reference: 'shaadi-profile.png' },
      profileText: 'Name: Local profile',
      image: new Uint8Array([4, 5, 6]),
    });

    expect(result.candidate).toMatchObject({
      originalProfile: 'Name: Local profile',
      source: { kind: 'shaadi', reference: 'shaadi-profile.png' },
      sourceScreenshotPath: expect.stringContaining('candidate-'),
    });
  });

  it('saves profile photos with the candidate and reads them back, flagging blurred ones', async () => {
    const agents = await loadAgents();
    const candidates = await import('./candidates.js');
    const sharp = new Uint8Array([9, 9, 9]);
    const blurred = new Uint8Array([8, 8]);
    const result = await agents.importMatchmakerCandidateProfile({
      source: { kind: 'shaadi', label: 'Shaadi.com screenshot import', reference: 'https://my.shaadi.com/profile?profileid=PHOTO12345' },
      profileText: 'Name: Priya',
      image: new Uint8Array([1]),
      photos: [{ bytes: sharp, extension: 'webp', blurred: false }, { bytes: blurred, extension: 'jpg', blurred: true }],
    });

    expect(result.candidate.photoPaths).toHaveLength(2);
    expect(candidates.loadMatchmakerCandidatePhotos(result.candidate.id)).toEqual([
      { bytes: sharp, mimeType: 'image/webp', blurred: false },
      { bytes: blurred, mimeType: 'image/jpeg', blurred: true },
    ]);
  });

  it('derives a display name at import, and renames without touching the original text', async () => {
    const agents = await loadAgents();
    const candidates = await import('./candidates.js');
    const result = await agents.importMatchmakerCandidateProfile({
      source: { kind: 'shaadi', label: 'Shaadi.com screenshot import', reference: 'https://my.shaadi.com/profile?profileid=NAME123456' },
      profileText: 'Aayushi G Đ | Preferred\nAbout Aayushi G\nID: SH21851909',
      image: new Uint8Array([1]),
    });
    expect(result.candidate.displayName).toBe('Aayushi G');

    const before = candidates.loadMatchmakerCandidateStore().candidates[0];
    const store = candidates.setMatchmakerCandidateDisplayName(before.id, 'Aayushi Gupta');
    const after = store.candidates[0];
    expect(after.displayName).toBe('Aayushi Gupta');
    expect(after.originalProfile).toBe(before.originalProfile);
    expect(after.evidenceRevision).toBe(before.evidenceRevision);
    expect(after.evidenceRevisions).toEqual(before.evidenceRevisions);
  });

  it('replaces a candidate\'s text with a fresh empty evidence revision, keeping history', async () => {
    const candidates = await import('./candidates.js');
    const created = candidates.createMatchmakerCandidate({
      originalProfile: 'Name: Invented Person',
      source: { kind: 'shaadi', label: 'Shaadi.com profile screenshot', reference: 'https://my.shaadi.com/profile?profileid=REPL123456' },
    });
    const store = candidates.replaceMatchmakerCandidateProfile(created.id, { profileText: 'About Real Name', displayName: 'Real Name' });
    const replaced = store.candidates.find((candidate) => candidate.id === created.id)!;
    expect(replaced).toMatchObject({ originalProfile: 'About Real Name', displayName: 'Real Name', evidenceRevision: 2, facts: [] });
    expect(replaced.analysis).toBeUndefined();
    expect(replaced.evidenceRevisions.map((revision) => revision.revision)).toEqual([1, 2]);
    expect(() => candidates.replaceMatchmakerCandidateProfile(created.id, { profileText: '  ' })).toThrow(/empty/);
  });

  it('deletes a candidate with its screenshot, photos and records', async () => {
    const candidates = await import('./candidates.js');
    const keep = candidates.createMatchmakerCandidate({ originalProfile: 'Keep me', source: { kind: 'manual', label: 'User entry' } });
    const drop = candidates.createMatchmakerCandidate({
      originalProfile: 'Drop me',
      source: { kind: 'manual', label: 'User entry' },
      screenshot: new Uint8Array([1, 2, 3]),
      photos: [{ bytes: new Uint8Array([4]), extension: 'jpg', blurred: false }],
    });
    const before = candidates.loadMatchmakerCandidateStore().candidates.find((item) => item.id === drop.id)!;
    const store = candidates.deleteMatchmakerCandidate(drop.id);
    expect(store.candidates.map((item) => item.id)).toEqual([keep.id]);
    expect(candidates.loadMatchmakerCandidateStore().candidates).toHaveLength(1);
    const files = [before.sourceScreenshotPath, ...(before.photoPaths ?? [])].filter(Boolean) as string[];
    expect(files).toHaveLength(2);
    for (const relative of files) await expect(fs.access(path.join(tmpDir, relative))).rejects.toThrow();
    expect(() => candidates.deleteMatchmakerCandidate(drop.id)).toThrow(/not found/);
  });

  it('refuses to save a candidate when OCR found no profile text', async () => {
    const agents = await loadAgents();
    await expect(agents.importMatchmakerCandidateProfile({
      source: { kind: 'shaadi', label: 'Shaadi.com screenshot import', reference: 'empty.png' },
      profileText: '   ',
      image: new Uint8Array([1]),
    })).rejects.toThrow(/No candidate profile text/);
  });

  it('marks absent criteria evidence as unknown instead of inventing an answer', async () => {
    const preferences = await import('./preferences.js');
    const criteria = [{ id: 'smoker', label: 'Does not smoke', kind: 'deal-breaker' as const }];
    const proposal = preferences.proposeMatchmakerPreferences('preferences-0', criteria).proposals[0];
    preferences.approveMatchmakerPreferenceProposal(proposal.id);
    const activeVersion = preferences.getApprovedPreferenceVersion();
    const candidates = await import('./candidates.js');
    const candidate = candidates.createMatchmakerCandidate({
      originalProfile: 'Based in Seattle.',
      source: { kind: 'manual', label: 'User entry' },
    });
    mocks.generated = {
      facts: [{ label: 'Location', value: 'Seattle', sourceExcerpt: 'Based in Seattle' }],
      unansweredQuestions: ['Does the candidate smoke?'],
      findings: [],
    };
    const agents = await loadAgents();
    // A missing finding, or one naming a criterion that does not exist ("N/A"),
    // is recorded as unknown instead of failing the whole analysis.
    mocks.generated = { ...mocks.generated as object, findings: [{ criterionId: 'N/A', status: 'unknown', explanation: 'x', evidenceExcerpts: [] }] };
    const lenient = await agents.runMatchmakerCandidateAnalyst(candidate.id);
    expect(lenient.analysis.findings).toEqual([expect.objectContaining({ criterionId: 'smoker', status: 'unknown', evidenceExcerpts: [] })]);
    expect(lenient.candidate.facts).toHaveLength(1);

    mocks.generated = {
      facts: [{ label: 'Location', value: 'Seattle', sourceExcerpt: 'Based in Seattle' }],
      unansweredQuestions: ['Does the candidate smoke?'],
      findings: [{ criterionId: 'smoker', status: 'unknown', explanation: 'The profile does not address smoking.', evidenceExcerpts: [] }],
    };

    const result = await agents.runMatchmakerCandidateAnalyst(candidate.id);
    expect(result.analysis.findings).toEqual([{
      criterionId: 'smoker',
      status: 'unknown',
      explanation: 'The profile does not address smoking.',
      evidenceExcerpts: [],
    }]);
    expect(result.candidate.analysis?.preferenceVersionId).toBe(activeVersion.id);
    expect(result.candidate.unansweredQuestions[0].question).toBe('Does the candidate smoke?');
  });

  it('stores an explicitly cited contradiction and rejects an unsupported one', async () => {
    const preferences = await import('./preferences.js');
    const proposal = preferences.proposeMatchmakerPreferences('preferences-0', [{ id: 'smoker', label: 'Does not smoke', kind: 'deal-breaker' }]).proposals[0];
    preferences.approveMatchmakerPreferenceProposal(proposal.id);
    const candidates = await import('./candidates.js');
    const candidate = candidates.createMatchmakerCandidate({ originalProfile: 'I smoke.', source: { kind: 'manual', label: 'User entry' } });
    const agents = await loadAgents();
    mocks.generated = { facts: [], unansweredQuestions: [], findings: [{ criterionId: 'smoker', status: 'contradiction', explanation: 'The profile states they smoke.', evidenceExcerpts: ['I smoke.'] }] };
    const result = await agents.runMatchmakerCandidateAnalyst(candidate.id);
    expect(result.analysis.findings[0]).toMatchObject({ status: 'contradiction', evidenceExcerpts: ['I smoke.'] });
    mocks.generated = { facts: [], unansweredQuestions: [], findings: [{ criterionId: 'smoker', status: 'contradiction', explanation: 'Unsupported.', evidenceExcerpts: [] }] };
    await expect(agents.runMatchmakerCandidateAnalyst(candidate.id)).rejects.toThrow(/could not verify any quotes/);
    expect(candidates.loadMatchmakerCandidateStore().candidates[0].evidenceRevision).toBe(result.candidate.evidenceRevision);
  });

  it('lets the Strategist compare engine results without generating scores', async () => {
    mocks.generated = {
      nextCandidateId: 'eligible-one',
      comparisons: [{ candidateId: 'eligible-one', rationale: 'Eligible with strong evidence coverage.' }],
    };
    const agents = await loadAgents();
    const results = await agents.runMatchmakerStrategist([
      { candidateId: 'eligible-one', displayName: 'Candidate A', score: 86, eligibility: 'eligible', assessment: 'Matches the approved criteria.' },
      { candidateId: 'mismatch-one', displayName: 'Candidate B', score: 0, eligibility: 'mismatch', assessment: 'Contradicts a deal-breaker.' },
    ]);

    expect(results.nextCandidateId).toBe('eligible-one');
    expect(results.comparisons[0].rationale).toContain('evidence coverage');
    expect(results).not.toHaveProperty('score');

    mocks.generated = { nextCandidateId: 'mismatch-one', comparisons: [] };
    await expect(agents.runMatchmakerStrategist([
      { candidateId: 'mismatch-one', displayName: 'Candidate B', score: 0, eligibility: 'mismatch', assessment: 'Contradicts a deal-breaker.' },
    ])).rejects.toThrow(/not eligible/);
  });
});
