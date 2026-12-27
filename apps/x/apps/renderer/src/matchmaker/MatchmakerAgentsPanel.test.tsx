import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { MatchmakerAgentsPanel as Panel } from './MatchmakerAgentsPanel';

vi.mock('@/components/settings-dialog', () => ({
  SettingsDialog: ({ children }: { children: ReactNode }) => children,
}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function MatchmakerAgentsPanel({ onOpenProfile = () => undefined, active }: { onOpenProfile?: (url: string) => void; active?: boolean }) {
  return <Panel onOpenProfile={onOpenProfile} active={active} />;
}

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

it('shows the complete analyst proposal before approval and clears it when dismissed', async () => {
  const initial = emptyPreferences();
  const criteria = [
    { id: 'origin', label: 'Family origin in Surat or Mumbai', kind: 'weighted' as const, weight: 4 },
    { id: 'citizenship', label: 'US citizenship', kind: 'deal-breaker' as const },
    { id: 'relocation', label: 'Location', kind: 'flexible' as const, flexibility: 'Open to relocation' },
  ];
  const proposal = { id: 'p1', baseVersionId: 'preferences-0', createdAt: '2026-12-26T00:00:00.000Z', criteria, source: 'analyst' as const, editableCriterionIds: [], status: 'proposed' as const };
  const state = { ...initial, proposals: [proposal] };
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'matchmaker:agents:getStatus') return { ready: true, model: 'gemma' };
    if (channel === 'matchmaker:preferences:get') return initial;
    if (channel === 'matchmaker:candidates:get') return emptyCandidateStore();
    if (channel === 'matchmaker:preferences:propose') return { suggestion: { criteria, rationale: 'Proposed criteria.', clarifyingQuestions: ['Which areas?'] }, proposal, state };
    if (channel === 'matchmaker:preferences:resolve') return { ...state, proposals: [{ ...proposal, status: 'dismissed' }] };
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke, on: vi.fn(() => () => undefined) });
  const app = render(<MatchmakerAgentsPanel />);
  fireEvent.change(await app.findByLabelText('Preference request'), { target: { value: 'Consider where they grew up.' } });
  fireEvent.click(app.getByRole('button', { name: 'Ask Preference Analyst' }));
  expect(await app.findByText('Which areas?')).toBeInTheDocument();
  const heading = app.getByRole('heading', { name: 'Complete proposed criteria' });
  const preview = heading.parentElement!;
  const fullList = heading.nextElementSibling;
  if (!(fullList instanceof HTMLElement)) throw new Error('Expected the complete criteria list');
  expect(within(fullList).getByText('Family origin in Surat or Mumbai (weighted: very important)')).toBeInTheDocument();
  expect(within(fullList).getByText('US citizenship (deal-breaker)')).toBeInTheDocument();
  expect(within(fullList).getByText('Location (flexible: Open to relocation)')).toBeInTheDocument();
  expect(within(preview).getByText('Approval adds new criteria and applies the edits shown; other existing criteria are preserved.')).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith('matchmaker:preferences:propose', { request: 'Consider where they grew up.', editableCriterionIds: [] });
  expect(invoke).not.toHaveBeenCalledWith('matchmaker:preferences:resolve', expect.anything());
  fireEvent.click(app.getByRole('button', { name: 'Dismiss' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('matchmaker:preferences:resolve', { proposalId: 'p1', action: 'dismiss' }));
  expect(app.queryByRole('heading', { name: 'Complete proposed criteria' })).not.toBeInTheDocument();
  expect(app.queryByText(/suggestion matches the active version/)).not.toBeInTheDocument();
});

it('shows saved proposals and warns when approving one would remove all criteria', async () => {
  const initial = {
    ...emptyPreferences(),
    proposals: [
      { id: 'p1', baseVersionId: 'preferences-0', createdAt: '2026-12-26T00:00:00.000Z', criteria: [{ id: 'nearby', label: 'Lives nearby', kind: 'weighted', weight: 3 }], rationale: 'Full list', status: 'proposed' },
      { id: 'p2', baseVersionId: 'preferences-0', createdAt: '2026-12-26T00:00:00.000Z', criteria: [], rationale: 'Clear list', status: 'proposed' },
    ],
  };
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'matchmaker:agents:getStatus') return { ready: false };
    if (channel === 'matchmaker:preferences:get') return initial;
    if (channel === 'matchmaker:candidates:get') return emptyCandidateStore();
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke, on: vi.fn(() => () => undefined) });
  const app = render(<MatchmakerAgentsPanel />);
  const full = (await app.findByText(/Pending criteria proposal.*Full list/)).parentElement!;
  const empty = app.getByText(/Pending criteria proposal.*Clear list/).parentElement!;
  expect(within(full).getByText('Lives nearby (weighted: moderately important)')).toBeInTheDocument();
  expect(within(full).getByText(/Older proposal with unknown origin.*replaces all active criteria/)).toBeInTheDocument();
  expect(within(empty).getByText('No criteria. Approving will remove all active criteria.')).toBeInTheDocument();
  expect(within(full).getByRole('button', { name: 'Approve' })).toBeEnabled();
  expect(within(empty).getByRole('button', { name: 'Approve' })).toBeEnabled();
});

it('only requests edits to selected existing criteria and previews additions and changes', async () => {
  const originalCriteria = [
    { id: 'location', label: 'Lives nearby', kind: 'weighted' as const, weight: 2 },
    { id: 'smoke', label: 'Does not smoke', kind: 'deal-breaker' as const },
  ];
  const initial = {
    ...emptyPreferences(),
    approvedVersions: [{ id: 'v1', version: 1, createdAt: '2026-12-26T00:00:00.000Z', criteria: originalCriteria }],
  };
  const criteria = [
    { ...originalCriteria[0], weight: 4 }, originalCriteria[1],
    { id: 'hiking', label: 'Enjoys hiking', kind: 'weighted' as const, weight: 3 },
  ];
  const proposal = { id: 'p1', baseVersionId: 'v1', createdAt: '2026-12-26T00:00:00.000Z', criteria, source: 'analyst' as const, editableCriterionIds: ['location'], status: 'proposed' as const };
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'matchmaker:agents:getStatus') return { ready: true };
    if (channel === 'matchmaker:preferences:get') return initial;
    if (channel === 'matchmaker:candidates:get') return emptyCandidateStore();
    if (channel === 'matchmaker:preferences:propose') return { suggestion: { criteria, rationale: 'Changes.', clarifyingQuestions: [] }, proposal, state: { ...initial, proposals: [proposal] } };
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke, on: vi.fn(() => () => undefined) });
  const app = render(<MatchmakerAgentsPanel />);
  expect(await app.findByText('Active criteria · version 1')).toBeInTheDocument();
  fireEvent.click(app.getByText('Select existing criteria to edit (optional)'));
  fireEvent.click(app.getByRole('checkbox', { name: 'Allow analyst to edit: Lives nearby' }));
  fireEvent.change(app.getByLabelText('Preference request'), { target: { value: 'Prioritize proximity and add hiking.' } });
  fireEvent.click(app.getByRole('button', { name: 'Ask Preference Analyst' }));
  const heading = await app.findByRole('heading', { name: 'Complete proposed criteria' });
  expect(invoke).toHaveBeenCalledWith('matchmaker:preferences:propose', { request: 'Prioritize proximity and add hiking.', editableCriterionIds: ['location'] });
  const preview = heading.parentElement!;
  const newCriteria = within(preview).getByRole('heading', { name: 'New criteria' }).parentElement!;
  expect(within(newCriteria).getByText('Enjoys hiking (weighted: moderately important)')).toBeInTheDocument();
  expect(within(preview).getByText('Lives nearby (weighted: somewhat important) → Lives nearby (weighted: very important)')).toBeInTheDocument();
  expect(within(preview).getByText('Does not smoke (deal-breaker)')).toBeInTheDocument();
  expect(app.getByRole('checkbox', { name: 'Allow analyst to edit: Lives nearby' })).not.toBeChecked();
});

it('shows unchanged analyst suggestions without suggesting that approval is available', async () => {
  const initial = emptyPreferences();
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'matchmaker:agents:getStatus') return { ready: true };
    if (channel === 'matchmaker:preferences:get') return initial;
    if (channel === 'matchmaker:candidates:get') return emptyCandidateStore();
    if (channel === 'matchmaker:preferences:propose') return { suggestion: { criteria: [], rationale: 'No changes.', clarifyingQuestions: [] }, proposal: null, state: initial };
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke, on: vi.fn(() => () => undefined) });
  const app = render(<MatchmakerAgentsPanel />);
  fireEvent.change(await app.findByLabelText('Preference request'), { target: { value: 'Clarify my criteria.' } });
  fireEvent.click(app.getByRole('button', { name: 'Ask Preference Analyst' }));
  expect(await app.findByRole('heading', { name: 'Complete suggested criteria' })).toBeInTheDocument();
  expect(app.queryByRole('button', { name: 'Approve criteria' })).not.toBeInTheDocument();
  expect(app.getByText('No criteria changes were saved; the suggestion matches the active version.')).toBeInTheDocument();
});

it('opens saved profile links from candidate names without treating viewer identities as direct links', async () => {
  const createdAt = '2026-12-25T00:00:00.000Z';
  const profile = (id: string, source: { kind: string; label: string; reference?: string; url?: string }) => ({
    id, displayName: id, createdAt, updatedAt: createdAt, originalProfile: 'Evidence', source,
    evidenceRevision: 1, facts: [], unansweredQuestions: [],
    evidenceRevisions: [{ revision: 1, createdAt, facts: [], unansweredQuestions: [] }], corrections: [],
  });
  const store = { ...emptyCandidateStore(), candidates: [
    profile('Shaadi', { kind: 'shaadi', label: 'Shaadi', reference: 'https://my.shaadi.com/profile?profileid=ABC123' }),
    profile('Share', { kind: 'jeevansathi', label: 'Jeevansathi', reference: 'jeevansathi-share:ABC123', url: 'https://www.jeevansathi.com/e/a10/50/?username=ABC123' }),
    profile('Viewer', { kind: 'jeevansathi', label: 'Jeevansathi', reference: 'https://www.jeevansathi.com/mymatches/profile?id=ABC123' }),
    profile('File', { kind: 'shaadi', label: 'Shaadi', reference: 'shaadi-ABC123.png' }),
    profile('Unsafe', { kind: 'manual', label: 'Manual', reference: 'javascript:alert(1)' }),
  ] };
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'matchmaker:agents:getStatus') return { ready: true, model: 'gemma' };
    if (channel === 'matchmaker:preferences:get') return emptyPreferences();
    if (channel === 'matchmaker:candidates:get') return store;
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke, on: vi.fn(() => () => undefined) });
  const onOpenProfile = vi.fn();
  const app = render(<MatchmakerAgentsPanel onOpenProfile={onOpenProfile} />);
  fireEvent.click((await app.findAllByRole('button', { name: "Open Shaadi's profile" }))[0]);
  fireEvent.click(app.getAllByRole('button', { name: "Open Share's profile" })[1]);
  expect(onOpenProfile.mock.calls).toEqual([
    ['https://my.shaadi.com/profile?profileid=ABC123'],
    ['https://www.jeevansathi.com/e/a10/50/?username=ABC123'],
  ]);
  expect(app.queryByRole('button', { name: "Open Viewer's profile" })).not.toBeInTheDocument();
  expect(app.queryByRole('button', { name: "Open File's profile" })).not.toBeInTheDocument();
  expect(app.queryByRole('button', { name: "Open Unsafe's profile" })).not.toBeInTheDocument();
  expect(app.getAllByText('No direct profile link saved.')).toHaveLength(3);
});

it('reloads captured profiles on return without discarding a draft', async () => {
  const createdAt = '2026-12-25T00:00:00.000Z';
  const captured = {
    id: 'new', displayName: 'Captured', createdAt, updatedAt: createdAt, originalProfile: 'Evidence',
    source: { kind: 'manual', label: 'Manual' }, evidenceRevision: 1, facts: [], unansweredQuestions: [],
    evidenceRevisions: [{ revision: 1, createdAt, facts: [], unansweredQuestions: [] }], corrections: [],
  };
  let store: { candidates: unknown[] } = emptyCandidateStore();
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'matchmaker:agents:getStatus') return { ready: true, model: 'gemma' };
    if (channel === 'matchmaker:preferences:get') return emptyPreferences();
    if (channel === 'matchmaker:candidates:get') return store;
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke, on: vi.fn(() => () => undefined) });
  const app = render(<MatchmakerAgentsPanel active />);
  await app.findByText('Save and analyze profiles to see compatibility.');
  fireEvent.click(app.getByRole('button', { name: 'Add profile fact' }));
  fireEvent.change(app.getByRole('textbox', { name: 'Profile fact 1 value' }), { target: { value: 'Unsaved detail' } });
  app.rerender(<MatchmakerAgentsPanel active={false} />);
  store = { ...emptyCandidateStore(), candidates: [captured] };
  app.rerender(<MatchmakerAgentsPanel active />);
  expect((await app.findAllByText('Captured')).length).toBeGreaterThan(0);
  expect(app.getByRole('textbox', { name: 'Profile fact 1 value' })).toHaveValue('Unsaved detail');
});

it('updates rankings and evidence explanations after approving a weight change without reanalyzing', async () => {
  const createdAt = '2026-12-25T00:00:00.000Z';
  const criteria = [
    { id: 'required', kind: 'deal-breaker' as const, label: 'Required' },
    { id: 'first', kind: 'weighted' as const, label: 'First preference', weight: 2 },
    { id: 'second', kind: 'weighted' as const, label: 'Second preference', weight: 3 },
  ];
  const nextCriteria = criteria.map((item) => item.id === 'first' ? { ...item, weight: 5 } : item);
  const initial = {
    ...emptyPreferences(),
    approvedVersions: [{ id: 'v1', version: 1, createdAt, criteria }],
    proposals: [{ id: 'p1', baseVersionId: 'v1', createdAt, criteria: nextCriteria, status: 'proposed' as const }],
  };
  const approved = {
    ...initial,
    approvedVersions: [...initial.approvedVersions, { id: 'v2', version: 2, createdAt, criteria: nextCriteria }],
    proposals: [{ ...initial.proposals[0], status: 'approved' as const }],
  };
  function profile(id: string, first: 'alignment' | 'possible-friction', second: 'alignment' | 'possible-friction') {
    const finding = (criterionId: string, status: 'alignment' | 'possible-friction') => ({ criterionId, status, explanation: 'Evidence found.', evidenceExcerpts: ['Evidence'] });
    const analysis = { preferenceVersionId: 'v1', findings: [finding('required', 'alignment'), finding('first', first), finding('second', second)] };
    return {
      id, displayName: id, createdAt, updatedAt: createdAt, originalProfile: 'Evidence',
      source: { kind: 'manual', label: 'Manual' }, evidenceRevision: 1, facts: [], unansweredQuestions: [], analysis,
      evidenceRevisions: [{ revision: 1, createdAt, facts: [], unansweredQuestions: [], analysis }], corrections: [],
    };
  }
  const store = { ...emptyCandidateStore(), candidates: [profile('Ada', 'alignment', 'possible-friction'), profile('Bea', 'possible-friction', 'alignment')] };
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'matchmaker:agents:getStatus') return { ready: true, model: 'gemma' };
    if (channel === 'matchmaker:preferences:get') return initial;
    if (channel === 'matchmaker:candidates:get') return store;
    if (channel === 'matchmaker:preferences:resolve') return approved;
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke, on: vi.fn(() => () => undefined) });
  const app = render(<MatchmakerAgentsPanel />);
  expect(await app.findByText('#1 · Bea · eligible')).toBeInTheDocument();
  expect(app.getByText('40/100 · Evidence coverage: 2/2 weighted preferences')).toBeInTheDocument();
  expect(app.getAllByText('First preference: alignment · somewhat important × 2/2 profiles')).toHaveLength(1);
  fireEvent.click(app.getByRole('button', { name: 'Approve' }));
  expect(await app.findByText('#1 · Ada · eligible')).toBeInTheDocument();
  expect(app.getByText('63/100 · Evidence coverage: 2/2 weighted preferences')).toBeInTheDocument();
  expect(invoke.mock.calls.some(([channel]) => channel === 'matchmaker:candidates:analyze')).toBe(false);
});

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

it('offers optional examples and saves text importance selections as numeric weights only in a proposal', async () => {
  const initial = {
    ...emptyPreferences(),
    approvedVersions: [{ id: 'v1', version: 1, createdAt: '2026-12-25T00:00:00.000Z', criteria: [{ id: 'existing', label: 'Enjoys hiking', kind: 'weighted' as const, weight: 4 }] }],
  };
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'matchmaker:agents:getStatus') return { ready: false };
    if (channel === 'matchmaker:preferences:get') return initial;
    if (channel === 'matchmaker:candidates:get') return emptyCandidateStore();
    if (channel === 'matchmaker:preferences:proposeCriteria') return initial;
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke, on: vi.fn(() => () => undefined) });
  const app = render(<MatchmakerAgentsPanel />);
  expect(await app.findByText('Active criteria · version 1')).toBeInTheDocument();
  expect(app.getByRole('combobox', { name: 'Preference 1 importance' })).toHaveValue('4');
  fireEvent.click(app.getByText('Browse suggested preferences'));
  const examples = app.getAllByRole('button', { name: /^Add example:/ });
  expect(examples.length).toBeGreaterThanOrEqual(30);
  expect(examples.length).toBeLessThanOrEqual(40);
  const add = app.getByRole('button', { name: 'Add example: Values kindness' });
  fireEvent.click(add);
  expect(add).toBeDisabled();
  expect(app.getByRole('textbox', { name: 'Preference 2 label' })).toHaveValue('Values kindness');
  const importance = app.getByRole('combobox', { name: 'Preference 2 importance' });
  expect(importance).toHaveValue('3');
  expect(importance).toHaveTextContent('Moderately important');
  fireEvent.change(importance, { target: { value: '5' } });
  expect(invoke).not.toHaveBeenCalledWith('matchmaker:preferences:resolve', expect.anything());
  expect(invoke).not.toHaveBeenCalledWith('matchmaker:preferences:proposeCriteria', expect.anything());
  fireEvent.click(app.getByRole('button', { name: 'Propose criteria changes' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('matchmaker:preferences:proposeCriteria', {
    baseVersionId: 'v1',
    criteria: [
      { id: 'existing', label: 'Enjoys hiking', kind: 'weighted', weight: 4 },
      { id: expect.any(String), label: 'Values kindness', kind: 'weighted', weight: 5 },
    ],
    rationale: 'Criteria edited directly by the user.',
  }));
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
