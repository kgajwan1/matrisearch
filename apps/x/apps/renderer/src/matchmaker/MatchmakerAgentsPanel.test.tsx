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
  vi.stubGlobal('ipc', { invoke });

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
  vi.stubGlobal('ipc', { invoke });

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
  vi.stubGlobal('ipc', { invoke });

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

it('shows the saved screenshot and full transcript for an imported candidate', async () => {
  const candidate = {
    id: 'candidate-shaadi',
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:00.000Z',
    originalProfile: 'Profile ID: Example\nAge: 28 years\nLocation: Mississauga, Canada',
    source: { kind: 'shaadi', label: 'Shaadi.com profile screenshot', reference: 'https://my.shaadi.com/profile?profileid=example' },
    sourceScreenshotPath: 'config/matchmaker-candidate-screenshots/candidate-shaadi.png',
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
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke });

  const app = render(<MatchmakerAgentsPanel />);
  expect(await app.findByAltText('Saved profile screenshot')).toHaveAttribute('src', 'data:image/png;base64,dGVzdA==');
  expect(app.getByText('Read full captured profile')).toBeInTheDocument();
  // The profile appears twice by design: a clamped preview and the full transcript.
  expect(app.getAllByText(/Age: 28 years/)).toHaveLength(2);
  expect(app.getAllByText(/Location: Mississauga, Canada/)).toHaveLength(2);
  expect(app.getByRole('button', { name: 'Select to analyze' })).toBeInTheDocument();
});
