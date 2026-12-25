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
import { matchmakerJeevansathiShareIdentity } from '@x/shared/dist/matchmaker.js';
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
  const [photos, setPhotos] = useState<Array<{ dataUrl: string; blurred: boolean }>>([]);
  const [screenshotError, setScreenshotError] = useState('');
  const [expanded, setExpanded] = useState(false);

  if (!candidate.sourceScreenshotPath && !candidate.photoPaths?.length) return null;
  if (screenshotError) return <p role="alert" className="text-xs text-destructive">Could not load saved images: {screenshotError}</p>;
  async function toggleImages() {
    if (!expanded && !dataUrl) {
      try {
        // Loaded on demand: a full-page screenshot is several MB.
        const [shot, gallery] = await Promise.all([
          candidate.sourceScreenshotPath
            ? window.ipc.invoke('matchmaker:candidates:getScreenshot', { candidateId: candidate.id })
            : Promise.resolve({ dataUrl: null }),
          candidate.photoPaths?.length
            ? window.ipc.invoke('matchmaker:candidates:getPhotos', { candidateId: candidate.id })
            : Promise.resolve({ photos: [] }),
        ]);
        setDataUrl(shot.dataUrl);
        setPhotos(gallery.photos);
      } catch (error) {
        setScreenshotError(errorMessage(error));
      }
    }
    setExpanded((visible) => !visible);
  }
  return <div className="w-full space-y-2">
    <Button variant="outline" size="sm" aria-expanded={expanded} onClick={() => void toggleImages()}>
      {expanded ? 'Hide photos and source screenshot' : 'View photos and source screenshot'}
    </Button>
    {expanded && photos.length > 0 && <div className="space-y-1">
      <div className="flex gap-2 overflow-x-auto">
        {photos.map((photo, index) => <img key={index} src={photo.dataUrl} alt={`Profile photo ${index + 1}${photo.blurred ? ' (blurred by the site)' : ''}`} className="h-40 shrink-0 rounded-xs object-cover" />)}
      </div>
      {photos.every((photo) => photo.blurred) && <p className="text-xs text-muted-foreground">The site showed these photos blurred for your account.</p>}
    </div>}
    {expanded && (dataUrl
      // Full-page screenshots are tall; scroll inside a box instead of shrinking to a sliver.
      ? <div className="max-h-96 overflow-y-auto rounded-xs border border-border"><img src={dataUrl} alt="Original profile screenshot" className="block w-full" /></div>
      : candidate.sourceScreenshotPath ? <div aria-label="Loading saved screenshot" className="h-20 w-16 animate-pulse rounded-xs bg-muted" /> : null)}
  </div>;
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
  // 2026-12-24 (review): a one-time input for a Jeevansathi Matches share link. It is
  // separate from the Profile URL field, which selecting a saved candidate fills in,
  // and it is cleared after every import so it can never label the next screenshot.
  const [jeevansathiShareInput, setJeevansathiShareInput] = useState('');
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [selectedCandidate, setSelectedCandidate] = useState<MatchmakerCandidate | null>(null);
  const [candidateError, setCandidateError] = useState('');
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [namesSummary, setNamesSummary] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [importProgress, setImportProgress] = useState<{ completed: number; total: number; fileName: string } | null>(null);
  const [importSummary, setImportSummary] = useState<{ imported: number; skipped: number; failures: Array<{ fileName: string; error: string }> } | null>(null);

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

  useEffect(() => window.ipc.on('matchmaker:candidates:importProgress', setImportProgress), []);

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

  // Two clicks: deleting also removes the saved screenshot, photos and any review records.
  async function deleteCandidate(candidateId: string) {
    setCandidateError('');
    setBusy(true);
    try {
      const result = await window.ipc.invoke('matchmaker:candidates:delete', { candidateId });
      setCandidateStore(result.store);
      setConfirmDeleteId(null);
      if (selectedCandidateId === candidateId) {
        setSelectedCandidateId(null);
        setSelectedCandidate(null);
      }
    } catch (error) {
      setCandidateError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function updateNames() {
    setCandidateError('');
    setNamesSummary('');
    setImporting(true);
    try {
      const result = await window.ipc.invoke('matchmaker:candidates:updateNames', null);
      setCandidateStore(result.store);
      setNamesSummary(`Names updated: ${result.updated} added, ${result.unresolved} could not be read.`);
    } catch (error) {
      setCandidateError(errorMessage(error));
    } finally {
      setImporting(false);
    }
  }

  // Same function the importer uses, so the form never accepts what the importer refuses.
  const jeevansathiShareLink = candidateSource === 'jeevansathi'
    && matchmakerJeevansathiShareIdentity(jeevansathiShareInput) !== null;

  async function importScreenshots() {
    setCandidateError('');
    // 2026-12-24 (review): text in the share-link box that is not a valid link is an
    // error, shown before the picker opens, not something to ignore silently.
    if (candidateSource === 'jeevansathi' && jeevansathiShareInput.trim() && !jeevansathiShareLink) {
      setCandidateError('That is not a Jeevansathi share link: it must be an https://www.jeevansathi.com link with a username= parameter. The Matches viewer address will not work.');
      return;
    }
    setImportSummary(null);
    setImportProgress(null);
    setImporting(true);
    try {
      const shareUrl = jeevansathiShareLink ? jeevansathiShareInput.trim() : '';
      const result = await window.ipc.invoke('matchmaker:candidates:importScreenshots', {
        ...(candidateSource === 'manual' ? {} : { source: candidateSource }),
        ...(shareUrl ? { jeevansathiShareUrl: shareUrl } : {}),
      });
      setCandidateStore(result.store);
      setSelectedCandidateId(null);
      setSelectedCandidate(null);
      if (!result.cancelled) setImportSummary({ imported: result.imported, skipped: result.skipped, failures: result.failures });
    } catch (error) {
      setCandidateError(errorMessage(error));
    } finally {
      setJeevansathiShareInput('');
      setImporting(false);
      setImportProgress(null);
    }
  }

  const currentPreferences = preferences?.approvedVersions.at(-1);
  const criteriaChanged = currentPreferences !== undefined
    && JSON.stringify(criteriaDraft) !== JSON.stringify(currentPreferences.criteria);
  const pendingProposals = preferences?.proposals.filter((proposal) => proposal.status === 'proposed') ?? [];

  return (
    <Page title="Matchmaker" description="Your saved profiles and source evidence. Local Gemma can extract facts; ranking is intentionally not connected yet." width="narrow">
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
          {candidateSource === 'jeevansathi' && (
            <Input
              aria-label="Jeevansathi share link"
              type="url"
              placeholder="Share link of one Matches profile (only for a single screenshot)"
              value={jeevansathiShareInput}
              onChange={(event) => setJeevansathiShareInput(event.target.value)}
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" disabled={busy || importing} onClick={() => void importScreenshots()}>
              {importing ? 'Importing screenshots…' : 'Import profile screenshots'}
            </Button>
            <Button variant="outline" disabled={busy || importing} onClick={() => void updateNames()}>Update names</Button>
            <span className="text-xs text-muted-foreground">{jeevansathiShareLink
              ? 'Share link recognized: choose one PNG of that profile. Its text is read on this device with OCR.'
              : 'Choose multiple PNGs; the picker opens in Downloads/Matchmaker. Text is read on this device with OCR, and the site is taken from each file name.'}{!jeevansathiShareLink && candidateSource === 'jeevansathi' ? " For a screenshot from Jeevansathi Matches, paste that profile's share link in the share-link box first." : ''}</span>
          </div>
          {namesSummary && <p role="status" className="text-sm">{namesSummary}</p>}
          {importProgress && <p role="status" className="text-sm text-muted-foreground">Importing {importProgress.completed} of {importProgress.total}: {importProgress.fileName}</p>}
          {importSummary && <div role="status" className="space-y-1 text-sm">
            <p>Screenshot import finished: {importSummary.imported} added, {importSummary.skipped} already saved, {importSummary.failures.length} failed.</p>
            {importSummary.failures.length > 0 && <ul className="list-disc pl-5 text-destructive">{importSummary.failures.map((failure) => <li key={failure.fileName}>{failure.fileName}: {failure.error}</li>)}</ul>}
          </div>}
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
                  {candidate.displayName && <p className="text-base font-medium">{candidate.displayName}</p>}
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
                {confirmDeleteId === candidate.id ? (
                  <>
                    <Button variant="destructive" size="sm" disabled={busy} onClick={() => void deleteCandidate(candidate.id)}>Confirm delete</Button>
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmDeleteId(null)}>Cancel</Button>
                  </>
                ) : (
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmDeleteId(candidate.id)}>Delete</Button>
                )}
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
