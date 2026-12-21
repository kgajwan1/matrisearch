import { useEffect, useState } from 'react';
import type {
  MatchmakerCandidate,
  MatchmakerCandidateStore,
  MatchmakerPreferenceProposal,
  MatchmakerPreferenceState,
  MatchmakerPreferenceSuggestion,
} from '@x/shared/dist/matchmaker.js';
import { Button } from '@/components/kit/button';
import { Card } from '@/components/kit/card';
import { Textarea } from '@/components/kit/textarea';
import { SettingsDialog } from '@/components/settings-dialog';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function criterionLabel(criterion: MatchmakerPreferenceState['approvedVersions'][number]['criteria'][number]): string {
  if (criterion.kind === 'weighted') return `${criterion.label} (weight ${criterion.weight})`;
  if (criterion.kind === 'flexible') return `${criterion.label} (flexible: ${criterion.flexibility})`;
  return `${criterion.label} (deal-breaker)`;
}

export function MatchmakerAgentsPanel() {
  const [model, setModel] = useState<{ ready: boolean; model?: string; message?: string } | null>(null);
  const [preferences, setPreferences] = useState<MatchmakerPreferenceState | null>(null);
  const [candidateStore, setCandidateStore] = useState<MatchmakerCandidateStore | null>(null);
  const [loadError, setLoadError] = useState('');
  const [preferenceRequest, setPreferenceRequest] = useState('');
  const [suggestion, setSuggestion] = useState<MatchmakerPreferenceSuggestion | null>(null);
  const [activeProposal, setActiveProposal] = useState<MatchmakerPreferenceProposal | null>(null);
  const [preferenceError, setPreferenceError] = useState('');
  const [candidateProfile, setCandidateProfile] = useState('');
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [selectedCandidate, setSelectedCandidate] = useState<MatchmakerCandidate | null>(null);
  const [candidateError, setCandidateError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const status = await window.ipc.invoke('matchmaker:agents:getStatus', null);
        if (active) setModel(status);
      } catch (error) {
        if (active) setModel({ ready: false, message: errorMessage(error) });
      }
      try {
        const [preferenceState, store] = await Promise.all([
          window.ipc.invoke('matchmaker:preferences:get', null),
          window.ipc.invoke('matchmaker:candidates:get', null),
        ]);
        if (active) {
          setPreferences(preferenceState);
          setCandidateStore(store);
        }
      } catch (error) {
        if (active) setLoadError(errorMessage(error));
      }
    })();
    return () => { active = false; };
  }, []);

  async function proposePreferences() {
    setBusy(true);
    setPreferenceError('');
    try {
      const result = await window.ipc.invoke('matchmaker:preferences:propose', { request: preferenceRequest });
      setSuggestion(result.suggestion);
      setActiveProposal(result.proposal);
      setPreferences(result.state);
    } catch (error) {
      setPreferenceError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function resolveProposal(proposalId: string, action: 'approve' | 'dismiss') {
    setBusy(true);
    setPreferenceError('');
    try {
      setPreferences(await window.ipc.invoke('matchmaker:preferences:resolve', { proposalId, action }));
      if (activeProposal?.id === proposalId) setActiveProposal(null);
    } catch (error) {
      setPreferenceError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function analyzeCandidate() {
    setBusy(true);
    setCandidateError('');
    try {
      let candidateId = selectedCandidateId;
      if (!candidateId) {
        const candidate = await window.ipc.invoke('matchmaker:candidates:create', {
          originalProfile: candidateProfile,
          source: { kind: 'manual', label: 'User entry' },
        });
        candidateId = candidate.id;
        setSelectedCandidateId(candidate.id);
        setSelectedCandidate(candidate);
        setCandidateStore((current) => current
          ? { ...current, candidates: [...current.candidates, candidate] }
          : { schemaVersion: 1, candidates: [candidate], assessments: [], reviewDecisions: [], feedback: [] });
      }
      const result = await window.ipc.invoke('matchmaker:candidates:analyze', { candidateId });
      setSelectedCandidate(result.candidate);
      setCandidateStore(result.store);
    } catch (error) {
      setCandidateError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  const currentPreferences = preferences?.approvedVersions.at(-1);
  const pendingProposals = preferences?.proposals.filter((proposal) => proposal.status === 'proposed') ?? [];

  return (
    <div className="min-h-0 flex-1 overflow-auto px-4 py-5 md:px-8">
      <div className="mx-auto max-w-4xl space-y-5">
        <header className="space-y-1">
          <h1 className="text-xl font-semibold">Matchmaker agents</h1>
          <p className="text-sm text-muted-foreground">Local interpretation with Gemma. Preference changes require your approval; compatibility scores are not generated by an agent.</p>
        </header>

        <Card size="md" tone={model?.ready ? 'success' : 'warning'} className="space-y-3">
          <div>
            <h2 className="font-medium">Ollama model</h2>
            <p className="text-sm text-muted-foreground">
              {model?.ready ? `Configured for ${model.model} via local Ollama.` : model?.message ?? 'Checking the selected model…'}
            </p>
          </div>
          <SettingsDialog defaultTab="models">
            <Button variant="outline" size="sm">Configure Ollama Gemma</Button>
          </SettingsDialog>
        </Card>

        {loadError && <p role="alert" className="text-sm text-destructive">Could not load Matchmaker data: {loadError}</p>}

        <Card size="lg" className="space-y-4">
          <div>
            <h2 className="font-semibold">Preference Analyst</h2>
            <p className="text-sm text-muted-foreground">Describe a preference to clarify or change. Gemma can suggest criteria, but cannot approve them.</p>
          </div>
          <Textarea
            aria-label="Preference request"
            rows={3}
            value={preferenceRequest}
            onChange={(event) => setPreferenceRequest(event.target.value)}
            placeholder="For example: living nearby matters more to me than I initially thought."
          />
          <Button disabled={busy || !preferenceRequest.trim()} onClick={() => void proposePreferences()}>
            {busy ? 'Working…' : 'Ask Preference Analyst'}
          </Button>
          {preferenceError && <p role="alert" className="text-sm text-destructive">{preferenceError}</p>}
          {suggestion && (
            <div className="space-y-2 rounded-md border border-border p-3">
              <p className="text-sm">{suggestion.rationale}</p>
              {suggestion.clarifyingQuestions.length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm">
                {suggestion.clarifyingQuestions.map((question, index) => <li key={`${index}-${question}`}>{question}</li>)}
              </ul>}
              {activeProposal && <div className="flex gap-2">
                <Button size="sm" disabled={busy} onClick={() => void resolveProposal(activeProposal.id, 'approve')}>Approve criteria</Button>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void resolveProposal(activeProposal.id, 'dismiss')}>Dismiss</Button>
              </div>}
              {!activeProposal && <p className="text-sm text-muted-foreground">No criteria changes were saved; the suggestion matches the active version.</p>}
            </div>
          )}
          {currentPreferences && <div className="space-y-1">
            <h3 className="text-sm font-medium">Active criteria · version {currentPreferences.version}</h3>
            {currentPreferences.criteria.length === 0
              ? <p className="text-sm text-muted-foreground">No criteria approved yet.</p>
              : <ul className="list-disc pl-5 text-sm">{currentPreferences.criteria.map((criterion) => <li key={criterion.id}>{criterionLabel(criterion)}</li>)}</ul>}
          </div>}
          {pendingProposals.filter((proposal) => proposal.id !== activeProposal?.id).map((proposal) => (
            <div key={proposal.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3">
              <p className="text-sm">Pending criteria proposal based on version {proposal.baseVersionId}: {proposal.rationale}</p>
              <div className="flex gap-2">
                <Button size="sm" disabled={busy} onClick={() => void resolveProposal(proposal.id, 'approve')}>Approve</Button>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void resolveProposal(proposal.id, 'dismiss')}>Dismiss</Button>
              </div>
            </div>
          ))}
        </Card>

        <Card size="lg" className="space-y-4">
          <div>
            <h2 className="font-semibold">Candidate Analyst</h2>
            <p className="text-sm text-muted-foreground">Paste a profile. The source is saved locally before analysis, so you can retry if Ollama is unavailable.</p>
          </div>
          <Textarea
            aria-label="Candidate profile"
            rows={5}
            value={candidateProfile}
            onChange={(event) => {
              setCandidateProfile(event.target.value);
              setSelectedCandidateId(null);
              setSelectedCandidate(null);
            }}
            placeholder="Paste candidate profile text…"
          />
          <Button disabled={busy || !candidateProfile.trim()} onClick={() => void analyzeCandidate()}>
            {busy ? 'Analyzing…' : selectedCandidateId ? 'Retry candidate analysis' : 'Save profile and analyze'}
          </Button>
          {candidateError && <p role="alert" className="text-sm text-destructive">{candidateError}</p>}
          {selectedCandidate?.analysis && <CandidateAnalysis candidate={selectedCandidate} currentPreferenceVersionId={currentPreferences?.id} />}
          {candidateStore && candidateStore.candidates.length > 0 && <div className="space-y-2">
            <h3 className="text-sm font-medium">Saved candidate profiles</h3>
            {candidateStore.candidates.map((candidate) => (
              <div key={candidate.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3">
                <p className="min-w-0 flex-1 truncate text-sm">{candidate.originalProfile}</p>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => {
                  setSelectedCandidateId(candidate.id);
                  setCandidateProfile(candidate.originalProfile);
                  setSelectedCandidate(candidate);
                }}>Select to retry</Button>
              </div>
            ))}
          </div>}
        </Card>

        <Card size="lg" tone="info" className="space-y-1">
          <h2 className="font-semibold">Matchmaking Strategist</h2>
          <p className="text-sm text-muted-foreground">The strategist accepts Compatibility Engine results only. It will explain which eligible candidate merits attention next; score generation remains deterministic and is not yet connected.</p>
        </Card>
      </div>
    </div>
  );
}

function CandidateAnalysis({ candidate, currentPreferenceVersionId }: { candidate: MatchmakerCandidate; currentPreferenceVersionId?: string }) {
  return (
    <div className="space-y-3 rounded-md border border-border p-3">
      <h3 className="font-medium">Evidence analysis · revision {candidate.evidenceRevision}</h3>
      {candidate.analysis && <p className="text-xs text-muted-foreground">
        Based on approved preference version {candidate.analysis.preferenceVersionId}
        {currentPreferenceVersionId && candidate.analysis.preferenceVersionId !== currentPreferenceVersionId ? ' · stale, reanalyze to use current criteria' : ''}
      </p>}
      {candidate.analysis?.findings.map((finding) => (
        <div key={finding.criterionId} className="space-y-1 border-t border-border pt-2">
          <p className="text-sm font-medium">{finding.status.replace('-', ' ')} · {finding.criterionId}</p>
          <p className="text-sm">{finding.explanation}</p>
          {finding.evidenceExcerpts.map((excerpt, index) => <blockquote key={`${index}-${excerpt}`} className="border-l-2 border-border pl-3 text-sm text-muted-foreground">“{excerpt}”</blockquote>)}
        </div>
      ))}
      <div>
        <h4 className="text-sm font-medium">Extracted facts</h4>
        {candidate.facts.length > 0
          ? <ul className="list-disc pl-5 text-sm">{candidate.facts.map((fact) => <li key={fact.id}><strong>{fact.label}:</strong> {fact.value} — “{fact.sourceExcerpt}”</li>)}</ul>
          : <p className="text-sm text-muted-foreground">No facts were extracted.</p>}
      </div>
      <div>
        <h4 className="text-sm font-medium">Missing information</h4>
        {candidate.unansweredQuestions.length > 0
          ? <ul className="list-disc pl-5 text-sm">{candidate.unansweredQuestions.map((question) => <li key={question.id}>{question.question}</li>)}</ul>
          : <p className="text-sm text-muted-foreground">No unanswered questions were returned.</p>}
      </div>
    </div>
  );
}
