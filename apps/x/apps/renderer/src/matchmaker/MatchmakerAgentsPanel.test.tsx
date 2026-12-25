import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { MatchmakerAgentsPanel } from './MatchmakerAgentsPanel';

vi.mock('@/components/settings-dialog', () => ({
  SettingsDialog: ({ children }: { children: ReactNode }) => children,
}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function emptyPreferences() {
  return {
    schemaVersion: 1 as const,
    profile: { facts: [] },
    approvedVersions: [{ id: 'preferences-0', version: 0, createdAt: '1970-01-01T00:00:00.000Z', criteria: [] }],
    proposals: [],
  };
}

function emptyCandidateStore() {
  return { schemaVersion: 1 as const, candidates: [], assessments: [], reviewDecisions: [], feedback: [] };
}

it.each([
  { kind: 'jeevansathi', label: 'Jeevansathi', reference: 'https://www.jeevansathi.com/profile' },
  { kind: 'shaadi', label: 'Shaadi.com', reference: 'https://www.shaadi.com/profile' },
])('keeps the $label source available when Gemma analysis fails', async ({ kind, label, reference }) => {
  const source = { kind, label: `User-provided text from ${label}`, reference };
  const candidate = {
    id: 'candidate-one',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    originalProfile: 'Based in Seattle.',
    source,
    evidenceRevision: 1,
    facts: [],
    unansweredQuestions: [],
    evidenceRevisions: [{ revision: 1, createdAt: '2026-12-20T00:00:00.000Z', facts: [], unansweredQuestions: [] }],
    corrections: [],
  };
  const analyzed = {
    ...candidate,
    evidenceRevision: 2,
    facts: [{ id: 'fact-one', label: 'Location', value: 'Seattle', sourceExcerpt: 'Based in Seattle' }],
    evidenceRevisions: [],
    analysis: { preferenceVersionId: 'preferences-0', findings: [] },
    unansweredQuestions: [{ id: 'question-one', question: 'Would they relocate?' }],
  };
  const store = { schemaVersion: 1, candidates: [], assessments: [], reviewDecisions: [], feedback: [] };
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'matchmaker:agents:getStatus') return { ready: false, message: 'Select Ollama Gemma.' };
    if (channel === 'matchmaker:preferences:get') return {
      schemaVersion: 1,
      profile: { facts: [] },
      approvedVersions: [{ id: 'preferences-0', version: 0, createdAt: '1970-01-01T00:00:00.000Z', criteria: [] }],
      proposals: [],
    };
    if (channel === 'matchmaker:candidates:get') return store;
    if (channel === 'matchmaker:candidates:create') return candidate;
    if (channel === 'matchmaker:candidates:analyze') {
      if (invoke.mock.calls.filter(([name]) => name === channel).length === 1) throw new Error('Ollama is unavailable');
      return { candidate: analyzed, analysis: { findings: [] }, store: { ...store, candidates: [analyzed] } };
    }
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke, on: vi.fn(() => () => undefined) });

  const app = render(<MatchmakerAgentsPanel />);
  fireEvent.change(app.getByLabelText('Profile source'), { target: { value: kind } });
  fireEvent.change(app.getByLabelText('Profile source reference'), { target: { value: reference } });
  const profileInput = app.getByRole('textbox', { name: 'Candidate profile' });
  fireEvent.change(profileInput, { target: { value: candidate.originalProfile } });
  fireEvent.click(app.getByRole('button', { name: 'Save profile and analyze' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('matchmaker:candidates:create', {
    originalProfile: candidate.originalProfile,
    source,
  }));
  expect(await app.findByRole('alert')).toHaveTextContent('Ollama is unavailable');
  expect(app.getByText(/No completed analysis for this evidence revision/)).toBeInTheDocument();
  expect(profileInput).toHaveValue(candidate.originalProfile);

  fireEvent.click(app.getByRole('button', { name: 'Analyze candidate' }));
  await waitFor(() => expect(app.getByText('Would they relocate?')).toBeInTheDocument());
  expect(invoke).toHaveBeenCalledWith('matchmaker:candidates:analyze', { candidateId: candidate.id });
});

it('saves profile facts separately and requires approval for directly edited criteria', async () => {
  const initial = emptyPreferences();
  const savedProfile = { ...initial, profile: { facts: [{ id: 'location', label: 'Location', value: 'Seattle' }] } };
  const proposed = {
    ...initial,
    proposals: [{ id: 'proposal-one', baseVersionId: 'preferences-0', createdAt: '2026-12-20T00:00:00.000Z', criteria: [{ id: 'nearby', label: 'Lives nearby', kind: 'weighted', weight: 3 }], rationale: 'Criteria edited directly by the user.', status: 'proposed' }],
  };
  const approved = {
    ...proposed,
    approvedVersions: [...initial.approvedVersions, { id: 'preferences-1', version: 1, createdAt: '2026-12-20T00:00:00.000Z', criteria: proposed.proposals[0].criteria }],
    proposals: [{ ...proposed.proposals[0], status: 'approved', resolvedAt: '2026-12-20T00:00:00.000Z' }],
  };
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'matchmaker:agents:getStatus') return { ready: false, message: 'Ollama unavailable' };
    if (channel === 'matchmaker:preferences:get') return initial;
    if (channel === 'matchmaker:candidates:get') return emptyCandidateStore();
    if (channel === 'matchmaker:preferences:saveProfile') return savedProfile;
    if (channel === 'matchmaker:preferences:proposeCriteria') return proposed;
    if (channel === 'matchmaker:preferences:resolve') return approved;
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke, on: vi.fn(() => () => undefined) });

  const app = render(<MatchmakerAgentsPanel />);
  fireEvent.click(await app.findByRole('button', { name: 'Add profile fact' }));
  fireEvent.change(app.getByLabelText('Profile fact 1 label'), { target: { value: 'Location' } });
  fireEvent.change(app.getByLabelText('Profile fact 1 value'), { target: { value: 'Seattle' } });
  fireEvent.click(app.getByRole('button', { name: 'Save profile' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('matchmaker:preferences:saveProfile', {
    facts: [expect.objectContaining({ label: 'Location', value: 'Seattle' })],
  }));

  fireEvent.click(app.getByRole('button', { name: 'Add preference' }));
  fireEvent.change(app.getByLabelText('Preference 1 label'), { target: { value: 'Lives nearby' } });
  fireEvent.click(app.getByRole('button', { name: 'Propose criteria changes' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('matchmaker:preferences:proposeCriteria', {
    baseVersionId: 'preferences-0',
    criteria: [{ id: expect.any(String), label: 'Lives nearby', kind: 'weighted', weight: 3 }],
    rationale: 'Criteria edited directly by the user.',
  }));
  expect(app.getByText(/Pending criteria proposal/)).toBeInTheDocument();
  expect(app.getByText('Active criteria · version 0')).toBeInTheDocument();

  fireEvent.click(app.getByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('matchmaker:preferences:resolve', { proposalId: 'proposal-one', action: 'approve' }));
  expect(app.getByText('Active criteria · version 1')).toBeInTheDocument();
});

it('corrects a candidate fact and displays the corrected value', async () => {
  const candidate = {
    id: 'candidate-one',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    originalProfile: 'Based in Seattle.',
    source: { kind: 'manual', label: 'User entry' },
    evidenceRevision: 1,
    facts: [{ id: 'fact-one', label: 'Location', value: 'Seattle', sourceExcerpt: 'Based in Seattle.' }],
    unansweredQuestions: [],
    analysis: { preferenceVersionId: 'preferences-0', findings: [] },
    evidenceRevisions: [{ revision: 1, createdAt: '2026-12-20T00:00:00.000Z', facts: [{ id: 'fact-one', label: 'Location', value: 'Seattle', sourceExcerpt: 'Based in Seattle.' }], unansweredQuestions: [], analysis: { preferenceVersionId: 'preferences-0', findings: [] } }],
    corrections: [],
  };
  const corrected = {
    ...candidate,
    updatedAt: '2026-12-21T00:00:00.000Z',
    evidenceRevision: 2,
    facts: [{ ...candidate.facts[0], value: 'Portland' }],
    analysis: undefined,
    evidenceRevisions: [candidate.evidenceRevisions[0], { revision: 2, createdAt: '2026-12-21T00:00:00.000Z', facts: [{ ...candidate.facts[0], value: 'Portland' }], unansweredQuestions: [] }],
    corrections: [{ id: 'correction-one', factId: 'fact-one', originalValue: 'Seattle', correctedValue: 'Portland', createdAt: '2026-12-21T00:00:00.000Z' }],
  };
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'matchmaker:agents:getStatus') return { ready: true, model: 'gemma4:12b' };
    if (channel === 'matchmaker:preferences:get') return emptyPreferences();
    if (channel === 'matchmaker:candidates:get') return { ...emptyCandidateStore(), candidates: [candidate] };
    if (channel === 'matchmaker:candidates:correctFact') return { ...emptyCandidateStore(), candidates: [corrected] };
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke, on: vi.fn(() => () => undefined) });

  const app = render(<MatchmakerAgentsPanel />);
  fireEvent.click(await app.findByRole('button', { name: 'Select to review' }));
  fireEvent.change(app.getByLabelText('Correct Location'), { target: { value: 'Portland' } });
  fireEvent.click(app.getByRole('button', { name: 'Save correction' }));

  await waitFor(() => expect(invoke).toHaveBeenCalledWith('matchmaker:candidates:correctFact', {
    candidateId: 'candidate-one', factId: 'fact-one', correctedValue: 'Portland',
  }));
  expect(await app.findByText('Location:')).toBeInTheDocument();
  expect(app.getByText('Portland', { exact: true })).toBeInTheDocument();
  expect(app.getByText(/Correction history/)).toBeInTheDocument();
});

it('shows the saved photos, screenshot and full transcript for an imported candidate', async () => {
  const candidate = {
    id: 'candidate-shaadi',
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:00.000Z',
    originalProfile: 'Profile ID: Example\nAge: 28 years\nLocation: Mississauga, Canada',
    source: { kind: 'shaadi', label: 'Shaadi.com profile screenshot', reference: 'https://my.shaadi.com/profile?profileid=example' },
    sourceScreenshotPath: 'config/matchmaker-candidate-screenshots/candidate-shaadi.png',
    photoPaths: ['config/matchmaker-candidate-photos/candidate-shaadi-1.webp', 'config/matchmaker-candidate-photos/candidate-shaadi-2-blur.webp'],
    evidenceRevision: 1,
    facts: [],
    unansweredQuestions: [],
    evidenceRevisions: [{ revision: 1, createdAt: '2026-12-22T00:00:00.000Z', facts: [], unansweredQuestions: [] }],
    corrections: [],
  };
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'matchmaker:agents:getStatus') return { ready: true, model: 'gemma4:12b' };
    if (channel === 'matchmaker:preferences:get') return emptyPreferences();
    if (channel === 'matchmaker:candidates:get') return { ...emptyCandidateStore(), candidates: [candidate] };
    if (channel === 'matchmaker:candidates:getScreenshot') return { dataUrl: 'data:image/png;base64,dGVzdA==' };
    if (channel === 'matchmaker:candidates:getPhotos') return { photos: [{ dataUrl: 'data:image/webp;base64,YQ==', blurred: false }, { dataUrl: 'data:image/webp;base64,Yg==', blurred: true }] };
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke, on: vi.fn(() => () => undefined) });

  const app = render(<MatchmakerAgentsPanel />);
  expect(invoke).not.toHaveBeenCalledWith('matchmaker:candidates:getScreenshot', { candidateId: candidate.id });
  fireEvent.click(await app.findByRole('button', { name: 'View photos and source screenshot' }));
  expect(await app.findByAltText('Original profile screenshot')).toHaveAttribute('src', 'data:image/png;base64,dGVzdA==');
  expect(app.getByAltText('Profile photo 1')).toHaveAttribute('src', 'data:image/webp;base64,YQ==');
  expect(app.getByAltText('Profile photo 2 (blurred by the site)')).toBeInTheDocument();
  expect(app.getByText('Read full captured profile')).toBeInTheDocument();
  // The profile appears twice by design: a clamped preview and the full transcript.
  expect(app.getAllByText(/Age: 28 years/)).toHaveLength(2);
  expect(app.getAllByText(/Location: Mississauga, Canada/)).toHaveLength(2);
  expect(app.getByRole('button', { name: 'Select to analyze' })).toBeInTheDocument();
});

it('imports selected source screenshots into the real candidate store', async () => {
  const candidate = {
    id: 'candidate-imported',
    createdAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
    originalProfile: 'Name: Example\nAge: 30',
    source: { kind: 'shaadi', label: 'Shaadi.com screenshot import', reference: 'shaadi-profile.png' },
    sourceScreenshotPath: 'config/matchmaker-candidate-screenshots/candidate-imported.png',
    evidenceRevision: 1,
    facts: [],
    unansweredQuestions: [],
    evidenceRevisions: [{ revision: 1, createdAt: '2026-12-24T00:00:00.000Z', facts: [], unansweredQuestions: [] }],
    corrections: [],
  };
  const store = { ...emptyCandidateStore(), candidates: [candidate] };
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'matchmaker:agents:getStatus') return { ready: true, model: 'gemma4:12b' };
    if (channel === 'matchmaker:preferences:get') return emptyPreferences();
    if (channel === 'matchmaker:candidates:get') return emptyCandidateStore();
    if (channel === 'matchmaker:candidates:importScreenshots') return { store, imported: 1, skipped: 2, failures: [], cancelled: false };
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke, on: vi.fn(() => () => undefined) });

  const app = render(<MatchmakerAgentsPanel />);
  const importButton = await app.findByRole('button', { name: 'Import profile screenshots' });
  // The site comes from each file name, so no source needs choosing first.
  expect(importButton).toBeEnabled();
  fireEvent.click(importButton);

  await waitFor(() => expect(invoke).toHaveBeenCalledWith('matchmaker:candidates:importScreenshots', {}));
  expect(await app.findByText('Screenshot import finished: 1 added, 2 already saved, 0 failed.')).toBeInTheDocument();
  expect(app.getAllByText(/Age: 30/)).toHaveLength(2);
  expect(app.getByRole('button', { name: 'View photos and source screenshot' })).toBeInTheDocument();
});

it('sends the individual Jeevansathi share link when importing a Matches screenshot', async () => {
  const store = emptyCandidateStore();
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'matchmaker:agents:getStatus') return { ready: true, model: 'gemma4:12b' };
    if (channel === 'matchmaker:preferences:get') return emptyPreferences();
    if (channel === 'matchmaker:candidates:get') return store;
    if (channel === 'matchmaker:candidates:importScreenshots') return { store, imported: 1, skipped: 0, failures: [], cancelled: false };
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke, on: vi.fn(() => () => undefined) });

  const app = render(<MatchmakerAgentsPanel />);
  const shareUrl = 'https://www.jeevansathi.com/e/a10/50/?username=TEST1234';
  fireEvent.change(app.getByRole('combobox', { name: 'Profile source' }), { target: { value: 'jeevansathi' } });
  fireEvent.change(app.getByRole('textbox', { name: 'Jeevansathi share link' }), { target: { value: shareUrl } });
  fireEvent.click(app.getByRole('button', { name: 'Import profile screenshots' }));

  expect(await app.findByText('Screenshot import finished: 1 added, 0 already saved, 0 failed.')).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith('matchmaker:candidates:importScreenshots', { source: 'jeevansathi', jeevansathiShareUrl: shareUrl });
  // One-time: the link is gone after the import, so it cannot label the next screenshot.
  expect(app.getByRole('textbox', { name: 'Jeevansathi share link' })).toHaveValue('');
});

it('rejects an invalid share link before opening the picker and never reads the Profile URL field', async () => {
  const store = emptyCandidateStore();
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'matchmaker:agents:getStatus') return { ready: true, model: 'gemma4:12b' };
    if (channel === 'matchmaker:preferences:get') return emptyPreferences();
    if (channel === 'matchmaker:candidates:get') return store;
    if (channel === 'matchmaker:candidates:importScreenshots') return { store, imported: 0, skipped: 0, failures: [], cancelled: true };
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke, on: vi.fn(() => () => undefined) });

  const app = render(<MatchmakerAgentsPanel />);
  fireEvent.change(app.getByRole('combobox', { name: 'Profile source' }), { target: { value: 'jeevansathi' } });
  // A stale Profile URL, even a valid-looking share link, is not the share-link box.
  fireEvent.change(app.getByRole('textbox', { name: 'Profile source reference' }), { target: { value: 'https://www.jeevansathi.com/e/a10/50/?username=TEST1234' } });
  fireEvent.change(app.getByRole('textbox', { name: 'Jeevansathi share link' }), { target: { value: 'https://www.jeevansathi.com/mymatches/profile?trackSource=TPL_SRP' } });
  expect(app.getByText(/paste that profile's share link in the share-link box first/)).toBeInTheDocument();
  fireEvent.click(app.getByRole('button', { name: 'Import profile screenshots' }));

  expect(await app.findByRole('alert')).toHaveTextContent('not a Jeevansathi share link');
  expect(invoke).not.toHaveBeenCalledWith('matchmaker:candidates:importScreenshots', expect.anything());

  // Emptying the box restores the normal batch import, still ignoring the Profile URL field.
  fireEvent.change(app.getByRole('textbox', { name: 'Jeevansathi share link' }), { target: { value: '' } });
  fireEvent.click(app.getByRole('button', { name: 'Import profile screenshots' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('matchmaker:candidates:importScreenshots', { source: 'jeevansathi' }));
});

it('shows candidate names and fills in missing ones with Update names', async () => {
  const base = {
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:00.000Z',
    source: { kind: 'shaadi', label: 'Shaadi.com profile screenshot' },
    evidenceRevision: 1,
    facts: [],
    unansweredQuestions: [],
    evidenceRevisions: [{ revision: 1, createdAt: '2026-12-22T00:00:00.000Z', facts: [], unansweredQuestions: [] }],
    corrections: [],
  };
  const before = { ...emptyCandidateStore(), candidates: [{ ...base, id: 'c1', originalProfile: 'Name:\nExperience:...' }] };
  const after = { ...emptyCandidateStore(), candidates: [{ ...before.candidates[0], displayName: 'Aayushi G' }] };
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'matchmaker:agents:getStatus') return { ready: true, model: 'gemma4:12b' };
    if (channel === 'matchmaker:preferences:get') return emptyPreferences();
    if (channel === 'matchmaker:candidates:get') return before;
    if (channel === 'matchmaker:candidates:updateNames') return { store: after, updated: 1, unresolved: 0 };
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke, on: vi.fn(() => () => undefined) });

  const app = render(<MatchmakerAgentsPanel />);
  fireEvent.click(await app.findByRole('button', { name: 'Update names' }));

  expect(await app.findByText('Aayushi G')).toBeInTheDocument();
  expect(app.getByText('Names updated: 1 added, 0 could not be read.')).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith('matchmaker:candidates:updateNames', null);
});
