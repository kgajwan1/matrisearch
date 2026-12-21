import { fireEvent, render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { MatchmakerAgentsPanel } from './MatchmakerAgentsPanel';

vi.mock('@/components/settings-dialog', () => ({
  SettingsDialog: ({ children }: { children: ReactNode }) => children,
}));

afterEach(() => vi.unstubAllGlobals());

it('keeps the saved profile available to retry when Gemma analysis fails', async () => {
  const candidate = {
    id: 'candidate-one',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    originalProfile: 'Based in Seattle.',
    source: { kind: 'manual', label: 'User entry' },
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
  const profileInput = app.getByRole('textbox', { name: 'Candidate profile' });
  fireEvent.change(profileInput, { target: { value: candidate.originalProfile } });
  fireEvent.click(app.getByRole('button', { name: 'Save profile and analyze' }));
  expect(await app.findByRole('alert')).toHaveTextContent('Ollama is unavailable');
  expect(app.queryByText(/Evidence analysis/)).not.toBeInTheDocument();
  expect(profileInput).toHaveValue(candidate.originalProfile);

  fireEvent.click(app.getByRole('button', { name: 'Retry candidate analysis' }));
  await waitFor(() => expect(app.getByText('Would they relocate?')).toBeInTheDocument());
  expect(invoke).toHaveBeenCalledWith('matchmaker:candidates:analyze', { candidateId: candidate.id });
});
