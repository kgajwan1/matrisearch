import { useEffect, useState } from 'react';
import type {
  MatchmakerCandidate,
  MatchmakerCandidateStore,
  MatchmakerCriterion,
  MatchmakerProfileFact,
  MatchmakerPreferenceProposal,
  MatchmakerPreferenceState,
  MatchmakerPreferenceSuggestion,
} from '@x/shared/dist/matchmaker.js';
import { Button } from '@/components/kit/button';
import { Card } from '@/components/kit/card';
import { Input, NativeSelect } from '@/components/kit/input';
import { Page, SectionTitle } from '@/components/kit/page';
import { Textarea } from '@/components/kit/textarea';
import { SettingsDialog } from '@/components/settings-dialog';

const MATCHMAKER_INTAKE_SOURCES = {
  manual: 'Other / manual entry',
  jeevansathi: 'Jeevansathi',
  shaadi: 'Shaadi.com',
} as const;

type MatchmakerIntakeSource = keyof typeof MATCHMAKER_INTAKE_SOURCES;

function isMatchmakerIntakeSource(value: string): value is MatchmakerIntakeSource {
  return Object.prototype.hasOwnProperty.call(MATCHMAKER_INTAKE_SOURCES, value);
}

function CandidateScreenshotPreview({ candidate }: { candidate: MatchmakerCandidate }) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [screenshotError, setScreenshotError] = useState('');

  useEffect(() => {
    if (!candidate.sourceScreenshotPath) return;
    let active = true;
    void window.ipc.invoke('matchmaker:candidates:getScreenshot', { candidateId: candidate.id })
      .then((result) => {
        if (active) setDataUrl(result.dataUrl);
      })
      .catch((error) => {
        if (active) setScreenshotError(errorMessage(error));
      });
    return () => { active = false; };
  }, [candidate.id, candidate.sourceScreenshotPath]);

  if (!candidate.sourceScreenshotPath) return null;
  if (screenshotError) return <p role="alert" className="text-xs text-destructive">Could not load saved screenshot: {screenshotError}</p>;
  if (!dataUrl) return <div aria-label="Loading saved screenshot" className="h-20 w-16 shrink-0 animate-pulse rounded-xs bg-muted" />;
  return <img src={dataUrl} alt="Saved profile screenshot" loading="lazy" className="h-20 w-16 shrink-0 rounded-xs object-cover" />;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function criterionLabel(criterion: MatchmakerPreferenceState['approvedVersions'][number]['criteria'][number]): string {
  if (criterion.kind === 'weighted') return `${criterion.label} (weight ${criterion.weight})`;
  if (criterion.kind === 'flexible') return `${criterion.label} (flexible: ${criterion.flexibility})`;
  return `${criterion.label} (deal-breaker)`;
}

function criterionWithKind(criterion: MatchmakerCriterion, kind: MatchmakerCriterion['kind']): MatchmakerCriterion {
  const base = { id: criterion.id, label: criterion.label };
  if (kind === 'deal-breaker') return { ...base, kind };
  if (kind === 'weighted') return { ...base, kind, weight: criterion.kind === 'weighted' ? criterion.weight : 3 };
  return { ...base, kind, flexibility: criterion.kind === 'flexible' ? criterion.flexibility : '' };
}

export function MatchmakerAgentsPanel() {
  const [model, setModel] = useState<{ ready: boolean; model?: string; message?: string } | null>(null);
  const [preferences, setPreferences] = useState<MatchmakerPreferenceState | null>(null);
  const [profileFacts, setProfileFacts] = useState<MatchmakerProfileFact[]>([]);
  const [criteriaDraft, setCriteriaDraft] = useState<MatchmakerCriterion[]>([]);
  const [candidateStore, setCandidateStore] = useState<MatchmakerCandidateStore | null>(null);
  const [loadError, setLoadError] = useState('');
  const [profileError, setProfileError] = useState('');
  const [criteriaError, setCriteriaError] = useState('');
  const [correctionDrafts, setCorrectionDrafts] = useState<Record<string, string>>({});
  const [preferenceRequest, setPreferenceRequest] = useState('');
  const [suggestion, setSuggestion] = useState<MatchmakerPreferenceSuggestion | null>(null);
  const [activeProposal, setActiveProposal] = useState<MatchmakerPreferenceProposal | null>(null);
  const [preferenceError, setPreferenceError] = useState('');
  const [candidateProfile, setCandidateProfile] = useState('');
  const [candidateSource, setCandidateSource] = useState<MatchmakerIntakeSource>('manual');
  const [candidateSourceReference, setCandidateSourceReference] = useState('');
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
          setProfileFacts(preferenceState.profile.facts);
          setCriteriaDraft(preferenceState.approvedVersions.at(-1)?.criteria ?? []);
          setCandidateStore(store);
        }
      } catch (error) {
        if (active) setLoadError(errorMessage(error));
      }
    })();
    return () => { active = false; };
  }, []);

  async function refreshModelStatus() {
    setCandidateError('');
    try {
      setModel(await window.ipc.invoke('matchmaker:agents:getStatus', null));
    } catch (error) {
      setModel({ ready: false, message: errorMessage(error) });
      setCandidateError(errorMessage(error));
    }
  }

  async function saveProfile() {
    setProfileError('');
    try {
      const state = await window.ipc.invoke('matchmaker:preferences:saveProfile', { facts: profileFacts });
      setPreferences(state);
      setProfileFacts(state.profile.facts);
    } catch (error) {
      setProfileError(errorMessage(error));
    }
  }

  async function proposeCriteria() {
    const baseVersionId = preferences?.approvedVersions.at(-1)?.id;
    if (!baseVersionId) {
      setCriteriaError('No approved preference version is available.');
      return;
    }
    setCriteriaError('');
    try {
      const state = await window.ipc.invoke('matchmaker:preferences:proposeCriteria', {
        baseVersionId,
        criteria: criteriaDraft,
        rationale: 'Criteria edited directly by the user.',
      });
      setPreferences(state);
    } catch (error) {
      setCriteriaError(errorMessage(error));
    }
  }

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
      const state = await window.ipc.invoke('matchmaker:preferences:resolve', { proposalId, action });
      setPreferences(state);
      if (action === 'approve') setCriteriaDraft(state.approvedVersions.at(-1)?.criteria ?? []);
      if (activeProposal?.id === proposalId) setActiveProposal(null);
    } catch (error) {
      setPreferenceError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function correctFact(factId: string, value: string) {
    if (!selectedCandidateId) return;
    setCandidateError('');
    try {
      const store = await window.ipc.invoke('matchmaker:candidates:correctFact', {
        candidateId: selectedCandidateId,
        factId,
        correctedValue: value,
      });
      setCandidateStore(store);
      setSelectedCandidate(store.candidates.find((candidate) => candidate.id === selectedCandidateId) ?? null);
    } catch (error) {
      setCandidateError(errorMessage(error));
    }
  }

  async function analyzeCandidate() {
    setBusy(true);
    setCandidateError('');
    try {
      let candidateId = selectedCandidateId;
      if (!candidateId) {
        const sourceLabel = candidateSource === 'manual'
          ? 'User entry'
          : `User-provided text from ${MATCHMAKER_INTAKE_SOURCES[candidateSource]}`;
        const candidate = await window.ipc.invoke('matchmaker:candidates:create', {
          originalProfile: candidateProfile,
          source: {
            kind: candidateSource,
            label: sourceLabel,
            ...(candidateSourceReference.trim() ? { reference: candidateSourceReference.trim() } : {}),
          },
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
  const criteriaChanged = currentPreferences !== undefined
    && JSON.stringify(criteriaDraft) !== JSON.stringify(currentPreferences.criteria);
  const pendingProposals = preferences?.proposals.filter((proposal) => proposal.status === 'proposed') ?? [];

  return (
    <Page title="Matchmaker agents" description="Local interpretation with Gemma. Preference changes require your approval; compatibility scores are not generated by an agent." width="narrow">
      <div className="space-y-5">

        <Card size="md" tone={model?.ready ? 'success' : 'warning'} className="space-y-3">
          <div>
            <SectionTitle size="sm">Ollama model</SectionTitle>
            <p className="text-sm text-muted-foreground">
              {model?.ready ? `Configured for ${model.model} via local Ollama.` : model?.message ?? 'Checking the selected model…'}
            </p>
          </div>
          <SettingsDialog defaultTab="models">
            <Button variant="outline" size="sm">Configure Ollama Gemma</Button>
          </SettingsDialog>
          <Button variant="outline" size="sm" onClick={() => void refreshModelStatus()}>Refresh model configuration</Button>
        </Card>

        {loadError && <p role="alert" className="text-sm text-destructive">Could not load Matchmaker data: {loadError}</p>}

        <Card size="lg" className="space-y-4">
          <div>
            <SectionTitle size="sm">Your profile</SectionTitle>
            <p className="text-sm text-muted-foreground">Facts about you are stored separately and never become partner criteria automatically.</p>
          </div>
          {profileFacts.map((fact, index) => <div key={fact.id} className="grid gap-2 sm:grid-cols-[1fr_2fr_auto]">
            <Input aria-label={`Profile fact ${index + 1} label`} value={fact.label} onChange={(event) => setProfileFacts((facts) => facts.map((item, itemIndex) => itemIndex === index ? { ...item, label: event.target.value } : item))} placeholder="Fact label" />
            <Input aria-label={`Profile fact ${index + 1} value`} value={fact.value} onChange={(event) => setProfileFacts((facts) => facts.map((item, itemIndex) => itemIndex === index ? { ...item, value: event.target.value } : item))} placeholder="Your answer" />
            <Button variant="outline" size="sm" onClick={() => setProfileFacts((facts) => facts.filter((_, itemIndex) => itemIndex !== index))}>Remove</Button>
          </div>)}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setProfileFacts((facts) => [...facts, { id: crypto.randomUUID(), label: '', value: '' }])}>Add profile fact</Button>
            <Button size="sm" onClick={() => void saveProfile()}>Save profile</Button>
          </div>
          {profileError && <p role="alert" className="text-sm text-destructive">Could not save profile: {profileError}</p>}
        </Card>

        <Card size="lg" className="space-y-4">
          <div>
            <SectionTitle size="sm">Preferences</SectionTitle>
            <p className="text-sm text-muted-foreground">Edit deal-breakers, weighted preferences, or flexibility. Saving creates a proposal; only approval activates a new version.</p>
          </div>
          {criteriaDraft.map((criterion, index) => <Card key={criterion.id} size="sm" className="grid gap-2 sm:grid-cols-[minmax(10rem,1fr)_10rem_8rem_auto]">
            <Input aria-label={`Preference ${index + 1} label`} value={criterion.label} onChange={(event) => setCriteriaDraft((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, label: event.target.value } : item))} placeholder="What matters?" />
            <NativeSelect aria-label={`Preference ${index + 1} type`} size="sm" value={criterion.kind} onChange={(event) => {
              const kind = event.target.value as MatchmakerCriterion['kind'];
              setCriteriaDraft((items) => items.map((item, itemIndex) => itemIndex === index ? criterionWithKind(item, kind) : item));
            }}>
              <option value="deal-breaker">Deal-breaker</option><option value="weighted">Weighted</option><option value="flexible">Flexible</option>
            </NativeSelect>
            {criterion.kind === 'weighted' ? <label className="flex items-center gap-2 text-xs text-muted-foreground">Weight <Input aria-label={`Preference ${index + 1} weight`} type="number" min="1" max="5" step="1" size="sm" className="w-16" value={criterion.weight} onChange={(event) => setCriteriaDraft((items) => items.map((item, itemIndex) => itemIndex === index && item.kind === 'weighted' ? { ...item, weight: Number(event.target.value) } : item))} /></label>
              : criterion.kind === 'flexible' ? <Input aria-label={`Preference ${index + 1} flexibility`} value={criterion.flexibility} onChange={(event) => setCriteriaDraft((items) => items.map((item, itemIndex) => itemIndex === index && item.kind === 'flexible' ? { ...item, flexibility: event.target.value } : item))} placeholder="How flexible?" />
                : <span className="self-center text-xs text-muted-foreground">Must be met</span>}
            <Button variant="outline" size="sm" onClick={() => setCriteriaDraft((items) => items.filter((_, itemIndex) => itemIndex !== index))}>Remove</Button>
          </Card>)}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setCriteriaDraft((items) => [...items, { id: crypto.randomUUID(), label: '', kind: 'weighted', weight: 3 }])}>Add preference</Button>
            <Button size="sm" disabled={!preferences || !criteriaChanged} onClick={() => void proposeCriteria()}>Propose criteria changes</Button>
          </div>
          {criteriaError && <p role="alert" className="text-sm text-destructive">Could not create criteria proposal: {criteriaError}</p>}
        </Card>

        <Card size="lg" className="space-y-4">
          <div>
            <SectionTitle size="sm">Preference Analyst</SectionTitle>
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
            <Card size="sm" className="space-y-2">
              <p className="text-sm">{suggestion.rationale}</p>
              {suggestion.clarifyingQuestions.length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm">
                {suggestion.clarifyingQuestions.map((question, index) => <li key={`${index}-${question}`}>{question}</li>)}
              </ul>}
              {activeProposal && <div className="flex gap-2">
                <Button size="sm" disabled={busy} onClick={() => void resolveProposal(activeProposal.id, 'approve')}>Approve criteria</Button>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void resolveProposal(activeProposal.id, 'dismiss')}>Dismiss</Button>
              </div>}
              {!activeProposal && <p className="text-sm text-muted-foreground">No criteria changes were saved; the suggestion matches the active version.</p>}
            </Card>
          )}
          {currentPreferences && <div className="space-y-1">
            <SectionTitle as="h3" size="sm">Active criteria · version {currentPreferences.version}</SectionTitle>
            {currentPreferences.criteria.length === 0
              ? <p className="text-sm text-muted-foreground">No criteria approved yet.</p>
              : <ul className="list-disc pl-5 text-sm">{currentPreferences.criteria.map((criterion) => <li key={criterion.id}>{criterionLabel(criterion)}</li>)}</ul>}
          </div>}
          {pendingProposals.filter((proposal) => proposal.id !== activeProposal?.id).map((proposal) => (
            <Card key={proposal.id} size="sm" className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm">Pending criteria proposal based on version {proposal.baseVersionId}: {proposal.rationale}</p>
              <div className="flex gap-2">
                <Button size="sm" disabled={busy} onClick={() => void resolveProposal(proposal.id, 'approve')}>Approve</Button>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void resolveProposal(proposal.id, 'dismiss')}>Dismiss</Button>
              </div>
            </Card>
          ))}
        </Card>

        <Card size="lg" className="space-y-4">
          <div>
            <SectionTitle size="sm">Candidate Analyst</SectionTitle>
            <p className="text-sm text-muted-foreground">Paste profile text or enable Auto-import profiles in the embedded browser. Screenshots and extracted profile text are saved locally.</p>
          </div>
          <label className="block space-y-1 text-sm">
            <span>Profile source</span>
            <NativeSelect
              aria-label="Profile source"
              value={candidateSource}
              onChange={(event) => {
                const source = event.target.value;
                setCandidateSource(isMatchmakerIntakeSource(source) ? source : 'manual');
                setSelectedCandidateId(null);
                setSelectedCandidate(null);
              }}
            >
              {Object.entries(MATCHMAKER_INTAKE_SOURCES).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </NativeSelect>
          </label>
          <Input
            aria-label="Profile source reference"
            type="url"
            placeholder="Profile URL (optional)"
            value={candidateSourceReference}
            onChange={(event) => {
              setCandidateSourceReference(event.target.value);
              setSelectedCandidateId(null);
              setSelectedCandidate(null);
            }}
          />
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
            {busy ? 'Analyzing…' : selectedCandidateId
              ? selectedCandidate?.analysis ? 'Retry candidate analysis' : 'Analyze candidate'
              : 'Save profile and analyze'}
          </Button>
          {candidateError && <p role="alert" className="text-sm text-destructive">{candidateError}</p>}
          {selectedCandidate && <CandidateAnalysis candidate={selectedCandidate} currentPreferenceVersionId={currentPreferences?.id} correctionDrafts={correctionDrafts} onCorrectionDraftChange={(factId, value) => setCorrectionDrafts((drafts) => ({ ...drafts, [factId]: value }))} onCorrectFact={(factId, value) => correctFact(factId, value)} />}
          {candidateStore && candidateStore.candidates.length > 0 && <div className="space-y-2">
            <SectionTitle as="h3" size="sm">Saved candidate profiles</SectionTitle>
            {candidateStore.candidates.map((candidate) => (
              <Card key={candidate.id} size="sm" className="flex flex-wrap items-start gap-3">
                <CandidateScreenshotPreview candidate={candidate} />
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="line-clamp-3 whitespace-pre-line text-sm">{candidate.originalProfile}</p>
                  <details className="text-xs">
                    <summary className="cursor-pointer text-muted-foreground">Read full captured profile</summary>
                    <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap font-sans text-xs">{candidate.originalProfile}</pre>
                  </details>
                  <p className="text-xs text-muted-foreground">
                    {candidate.source.label}{candidate.source.reference ? ` · ${candidate.source.reference}` : ''}
                  </p>
                </div>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => {
                  setSelectedCandidateId(candidate.id);
                  setCandidateProfile(candidate.originalProfile);
                  setCandidateSource(isMatchmakerIntakeSource(candidate.source.kind)
                    ? candidate.source.kind
                    : 'manual');
                  setCandidateSourceReference(candidate.source.reference ?? '');
                  setSelectedCandidate(candidate);
                }}>{candidate.analysis ? 'Select to review' : 'Select to analyze'}</Button>
              </Card>
            ))}
          </div>}
        </Card>

        <Card size="lg" tone="info" className="space-y-1">
          <SectionTitle size="sm">Matchmaking Strategist</SectionTitle>
          <p className="text-sm text-muted-foreground">The strategist accepts Compatibility Engine results only. It will explain which eligible candidate merits attention next; score generation remains deterministic and is not yet connected.</p>
        </Card>
      </div>
    </Page>
  );
}

function CandidateAnalysis({ candidate, currentPreferenceVersionId, correctionDrafts, onCorrectionDraftChange, onCorrectFact }: {
  candidate: MatchmakerCandidate;
  currentPreferenceVersionId?: string;
  correctionDrafts: Record<string, string>;
  onCorrectionDraftChange: (factId: string, value: string) => void;
  onCorrectFact: (factId: string, value: string) => Promise<void>;
}) {
  return (
    <Card size="sm" className="space-y-3">
      <SectionTitle as="h3" size="sm">Evidence analysis · revision {candidate.evidenceRevision}</SectionTitle>
      {candidate.analysis && <p className="text-xs text-muted-foreground">
        Based on approved preference version {candidate.analysis.preferenceVersionId}
        {currentPreferenceVersionId && candidate.analysis.preferenceVersionId !== currentPreferenceVersionId ? ' · stale, reanalyze to use current criteria' : ''}
      </p>}
      {!candidate.analysis && <p className="text-sm text-muted-foreground">No completed analysis for this evidence revision. Retry analysis when Ollama is available.</p>}
      {candidate.analysis?.findings.map((finding) => (
        <div key={finding.criterionId} className="space-y-1 border-t border-border pt-2">
          <p className="text-sm font-medium">{finding.status.replace('-', ' ')} · {finding.criterionId}</p>
          <p className="text-sm">{finding.explanation}</p>
          {finding.evidenceExcerpts.map((excerpt, index) => <blockquote key={`${index}-${excerpt}`} className="border-l-2 border-border pl-3 text-sm text-muted-foreground">“{excerpt}”</blockquote>)}
        </div>
      ))}
      <div>
        <SectionTitle as="h4" size="sm">Extracted facts</SectionTitle>
        {candidate.facts.length > 0
          ? <div className="space-y-2">{candidate.facts.map((fact) => <Card key={fact.id} size="sm" className="space-y-1">
            <p className="text-sm"><strong>{fact.label}:</strong> {fact.value}</p>
            <blockquote className="border-l-2 border-border pl-3 text-sm text-muted-foreground">“{fact.sourceExcerpt}”</blockquote>
            <div className="flex flex-wrap gap-2">
              <Input aria-label={`Correct ${fact.label}`} className="min-w-48 flex-1" value={correctionDrafts[fact.id] ?? fact.value} onChange={(event) => onCorrectionDraftChange(fact.id, event.target.value)} />
              <Button variant="outline" size="sm" disabled={(correctionDrafts[fact.id] ?? fact.value) === fact.value} onClick={() => void onCorrectFact(fact.id, correctionDrafts[fact.id] ?? fact.value)}>Save correction</Button>
            </div>
          </Card>)}</div>
          : <p className="text-sm text-muted-foreground">No facts were extracted.</p>}
      </div>
      {candidate.corrections.length > 0 && <div>
        <SectionTitle as="h4" size="sm">Correction history</SectionTitle>
        <ul className="list-disc pl-5 text-sm">{candidate.corrections.map((correction) => <li key={correction.id}>{correction.originalValue} → {correction.correctedValue}</li>)}</ul>
      </div>}
      <div>
        <SectionTitle as="h4" size="sm">Missing information</SectionTitle>
        {candidate.unansweredQuestions.length > 0
          ? <ul className="list-disc pl-5 text-sm">{candidate.unansweredQuestions.map((question) => <li key={question.id}>{question.question}</li>)}</ul>
          : <p className="text-sm text-muted-foreground">No unanswered questions were returned.</p>}
      </div>
    </Card>
  );
}
