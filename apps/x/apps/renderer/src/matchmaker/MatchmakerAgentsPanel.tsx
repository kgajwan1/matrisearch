import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  MatchmakerCandidate,
  MatchmakerCandidateStore,
  MatchmakerCriterion,
  MatchmakerProfileFact,
  MatchmakerPreferenceProposal,
  MatchmakerPreferenceState,
  MatchmakerPreferenceSuggestion,
} from '@x/shared/dist/matchmaker.js';
import { isMatchmakerJeevansathiViewerUrl, matchmakerJeevansathiShareIdentity, matchmakerSourceFromProfileUrl, matchmakerJeevansathiShareReference } from '@x/shared/dist/matchmaker.js';
import { calculateMatchmakerCompatibility } from '@x/shared/dist/matchmaker-compatibility.js';
import { Button, TextButton } from '@/components/kit/button';
import { Card } from '@/components/kit/card';
import { Checkbox, Input, NativeSelect } from '@/components/kit/input';
import { Page, SectionTitle } from '@/components/kit/page';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/kit/tabs';
import { Textarea } from '@/components/kit/textarea';
import { SettingsDialog } from '@/components/settings-dialog';
import { MatchmakerPhotoRatings } from './MatchmakerPhotoRatings';
import { Pager } from './pagination';
import { usePagination } from './use-pagination';
import { PREFERENCE_IMPORTANCE, PREFERENCE_SUGGESTIONS, preferenceImportanceLabel } from './preference-suggestions';

const MATCHMAKER_INTAKE_SOURCES = {
  manual: 'Other / manual entry',
  jeevansathi: 'Jeevansathi',
  shaadi: 'Shaadi.com',
} as const;

const MATCHMAKER_PAGES = {
  rankings: 'Rankings',
  profile: 'Your profile',
  preferences: 'Preferences',
  review: 'Candidate review',
  saved: 'Saved profiles',
  ratings: 'Photo ratings',
} as const;

type MatchmakerPage = keyof typeof MATCHMAKER_PAGES;
type MatchmakerIntakeSource = keyof typeof MATCHMAKER_INTAKE_SOURCES;

function isMatchmakerPage(value: string): value is MatchmakerPage {
  return Object.prototype.hasOwnProperty.call(MATCHMAKER_PAGES, value);
}

function isMatchmakerIntakeSource(value: string): value is MatchmakerIntakeSource {
  return Object.prototype.hasOwnProperty.call(MATCHMAKER_INTAKE_SOURCES, value);
}

function candidateLinkUrl(candidate: MatchmakerCandidate): string | null {
  const { url, reference } = candidate.source;
  if (url && reference?.startsWith('jeevansathi-share:')) return url;
  return reference && matchmakerSourceFromProfileUrl(reference)?.kind === 'shaadi' ? reference : null;
}

// 2026-12-27 (review): a re-import keeps the replaced text and screenshot; this is where they are read.
function CandidateSourceHistory({ candidate }: { candidate: MatchmakerCandidate }) {
  const [screenshots, setScreenshots] = useState<Record<number, string>>({});
  const [error, setError] = useState('');
  if (!candidate.sourceHistory?.length) return null;
  async function show(sourceEvidenceRevision: number) {
    setError('');
    try {
      const { dataUrl } = await window.ipc.invoke('matchmaker:candidates:getScreenshot', { candidateId: candidate.id, sourceEvidenceRevision });
      if (dataUrl) setScreenshots((shown) => ({ ...shown, [sourceEvidenceRevision]: dataUrl }));
    } catch (err) {
      setError(errorMessage(err));
    }
  }
  return <details className="text-xs open:w-full">
    <summary className="cursor-pointer text-muted-foreground">Earlier versions ({candidate.sourceHistory.length})</summary>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {candidate.sourceHistory.map((item) => {
      const replaced = new Date(item.archivedAt).toLocaleString();
      return <div key={item.evidenceRevision} className="mt-2 space-y-1">
        <p className="font-medium">Replaced {replaced}</p>
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap font-sans">{item.originalProfile}</pre>
        {item.sourceScreenshotPath && (screenshots[item.evidenceRevision]
          ? <img src={screenshots[item.evidenceRevision]} alt={`Screenshot replaced ${replaced}`} className="max-h-96 overflow-auto" />
          : <Button variant="outline" size="sm" onClick={() => void show(item.evidenceRevision)}>View earlier screenshot</Button>)}
      </div>;
    })}
  </details>;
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
  return <div className={expanded ? 'w-full space-y-2' : undefined}>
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
  if (criterion.kind === 'weighted') return `${criterion.label} (weighted: ${preferenceImportanceLabel(criterion.weight).toLowerCase()})`;
  if (criterion.kind === 'flexible') return `${criterion.label} (flexible: ${criterion.flexibility})`;
  return `${criterion.label} (deal-breaker)`;
}

function CriteriaPreview({ criteria, isProposal, source, baseCriteria }: {
  criteria: MatchmakerCriterion[];
  isProposal: boolean;
  source?: MatchmakerPreferenceProposal['source'];
  baseCriteria?: MatchmakerCriterion[];
}) {
  const before = new Map((baseCriteria ?? []).map((criterion) => [criterion.id, criterion]));
  const added = criteria.filter((criterion) => !before.has(criterion.id));
  const edited = criteria.flatMap((criterion) => {
    const previous = before.get(criterion.id);
    return previous && JSON.stringify(previous) !== JSON.stringify(criterion) ? [{ previous, criterion }] : [];
  });
  return <div className="space-y-1">
    {isProposal && source === 'analyst' && <div className="space-y-1">
      <p className="text-sm text-muted-foreground">Approval adds new criteria and applies the edits shown; other existing criteria are preserved.</p>
      {!baseCriteria && <p className="text-sm text-destructive">The base version is unavailable, so changes cannot be shown.</p>}
      {baseCriteria && added.length > 0 && <div>
        <SectionTitle as="h4" size="sm">New criteria</SectionTitle>
        <ul className="list-disc pl-5 text-sm">{added.map((criterion) => <li key={criterion.id}>{criterionLabel(criterion)}</li>)}</ul>
      </div>}
      {baseCriteria && edited.length > 0 && <div>
        <SectionTitle as="h4" size="sm">Changes to existing criteria</SectionTitle>
        <ul className="list-disc pl-5 text-sm">{edited.map(({ previous, criterion }) => <li key={criterion.id}>{criterionLabel(previous)} → {criterionLabel(criterion)}</li>)}</ul>
      </div>}
    </div>}
    <SectionTitle as="h4" size="sm">Complete {isProposal ? 'proposed' : 'suggested'} criteria</SectionTitle>
    {isProposal && source !== 'analyst' && <p className="text-sm text-muted-foreground">{source === 'manual' ? 'Direct-edit proposal.' : 'Older proposal with unknown origin.'} Approving replaces all active criteria with this list.</p>}
    {criteria.length > 0
      ? <ul className="list-disc pl-5 text-sm">{criteria.map((criterion) => <li key={criterion.id}>{criterionLabel(criterion)}</li>)}</ul>
      : <p className="text-sm">{isProposal ? 'No criteria. Approving will remove all active criteria.' : 'No criteria.'}</p>}
  </div>;
}

function criterionWithKind(criterion: MatchmakerCriterion, kind: MatchmakerCriterion['kind']): MatchmakerCriterion {
  const base = { id: criterion.id, label: criterion.label };
  if (kind === 'deal-breaker') return { ...base, kind };
  if (kind === 'weighted') return { ...base, kind, weight: criterion.kind === 'weighted' ? criterion.weight : 3 };
  return { ...base, kind, flexibility: criterion.kind === 'flexible' ? criterion.flexibility : '' };
}

function candidateProfileUrl(candidate: MatchmakerCandidate): string | null {
  for (const value of [candidate.source.url, candidate.source.reference]) {
    if (!value) continue;
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
      if (isMatchmakerJeevansathiViewerUrl(value) && !matchmakerJeevansathiShareReference(value)) continue;
      return url.href;
    } catch {
      continue;
    }
  }
  return null;
}

function CandidateName({ candidate, onOpenProfile }: { candidate: MatchmakerCandidate; onOpenProfile: (url: string) => void }) {
  const name = candidate.displayName ?? `Profile ${candidate.id}`;
  const url = candidateProfileUrl(candidate);
  return url
    ? <TextButton aria-label={`Open ${name}'s profile`} onClick={() => onOpenProfile(url)}>{name}</TextButton>
    : <>{name}</>;
}

function ModelStatusCard({ model, onRefresh }: {
  model: { ready: boolean; model?: string; message?: string } | null;
  onRefresh: () => void;
}) {
  return <Card size="md" tone={model?.ready ? 'success' : 'warning'} className="space-y-3">
    <div>
      <SectionTitle size="sm">Ollama model</SectionTitle>
      <p className="text-sm text-muted-foreground">
        {model?.ready ? `Configured for ${model.model} via local Ollama.` : model?.message ?? 'Checking the selected model…'}
      </p>
    </div>
    <div className="flex flex-wrap gap-2">
      <SettingsDialog defaultTab="models">
        <Button variant="outline" size="sm">Configure Ollama Gemma</Button>
      </SettingsDialog>
      <Button variant="outline" size="sm" onClick={onRefresh}>Refresh model configuration</Button>
    </div>
  </Card>;
}

export function MatchmakerAgentsPanel({ onOpenProfile, onImportShareLink, onSendRequest, active = true }: {
  onOpenProfile: (url: string) => void;
  onImportShareLink: (url: string, replace?: boolean) => Promise<{ store: MatchmakerCandidateStore; status: 'imported' | 'updated' | 'already-saved' }>;
  onSendRequest: (profileUrl: string, candidateId: string) => Promise<void>;
  active?: boolean;
}) {
  const [page, setPage] = useState<MatchmakerPage>('rankings');
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef<Record<MatchmakerPage, number>>({ rankings: 0, profile: 0, preferences: 0, review: 0, saved: 0, ratings: 0 });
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
  const [editableCriterionIds, setEditableCriterionIds] = useState<string[]>([]);
  const [suggestion, setSuggestion] = useState<MatchmakerPreferenceSuggestion | null>(null);
  const [activeProposal, setActiveProposal] = useState<MatchmakerPreferenceProposal | null>(null);
  const [preferenceError, setPreferenceError] = useState('');
  const [candidateProfile, setCandidateProfile] = useState('');
  const [candidateSource, setCandidateSource] = useState<MatchmakerIntakeSource>('manual');
  const [candidateSourceReference, setCandidateSourceReference] = useState('');
  // 2026-12-24 (review): a one-time input for a Jeevansathi Matches share link. It is
  // separate from the Profile URL field, which selecting a saved candidate fills in,
  // and it is cleared after every import so it can never label the next screenshot.
  const [shaadiLinkInput, setShaadiLinkInput] = useState('');
  const [jeevansathiShareInput, setJeevansathiShareInput] = useState('');
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [selectedCandidate, setSelectedCandidate] = useState<MatchmakerCandidate | null>(null);
  const [candidateError, setCandidateError] = useState('');
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [namesSummary, setNamesSummary] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmReimportId, setConfirmReimportId] = useState<string | null>(null);
  const [confirmSendId, setConfirmSendId] = useState<string | null>(null);
  const [importProgress, setImportProgress] = useState<{ completed: number; total: number; fileName: string } | null>(null);
  const [importSummary, setImportSummary] = useState<{ imported: number; skipped: number; failures: Array<{ fileName: string; error: string }> } | null>(null);

  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollPositions.current[page];
  }, [page]);

  function navigateTo(next: MatchmakerPage) {
    if (next === page) return;
    if (scrollRef.current) scrollPositions.current[page] = scrollRef.current.scrollTop;
    setPage(next);
  }

  function selectCandidate(candidate: MatchmakerCandidate) {
    setCandidateError('');
    setSelectedCandidateId(candidate.id);
    setCandidateProfile(candidate.originalProfile);
    setCandidateSource(isMatchmakerIntakeSource(candidate.source.kind) ? candidate.source.kind : 'manual');
    setCandidateSourceReference(candidate.source.reference ?? '');
    setSelectedCandidate(candidate);
    scrollPositions.current.review = 0;
    navigateTo('review');
  }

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

  // 2026-12-25 (review fix): the panel stays mounted behind the browser so drafts
  // survive, so it has to reload whatever the browser captured when it comes back.
  const wasActive = useRef(active);
  useEffect(() => {
    if (wasActive.current === active) return;
    wasActive.current = active;
    if (!active) return;
    void (async () => {
      try {
        const store = await window.ipc.invoke('matchmaker:candidates:get', null);
        setCandidateStore(store);
        setSelectedCandidate((current) => current && (store.candidates.find((item) => item.id === current.id) ?? null));
        setLoadError('');
      } catch (error) {
        setLoadError(errorMessage(error));
      }
    })();
  }, [active]);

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
      const result = await window.ipc.invoke('matchmaker:preferences:propose', { request: preferenceRequest, editableCriterionIds });
      setSuggestion(result.suggestion);
      setActiveProposal(result.proposal);
      setPreferences(result.state);
      setEditableCriterionIds([]);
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
      if (action === 'approve') {
        setCriteriaDraft(state.approvedVersions.at(-1)?.criteria ?? []);
        setEditableCriterionIds([]);
      }
      if (activeProposal?.id === proposalId) {
        setActiveProposal(null);
        setSuggestion(null);
      }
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
        setCandidateProfile('');
        setCandidateSourceReference('');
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

  async function importShareLink() {
    setCandidateError('');
    const shaadi = candidateSource === 'shaadi';
    const link = (shaadi ? shaadiLinkInput : jeevansathiShareInput).trim();
    if (shaadi ? matchmakerSourceFromProfileUrl(link)?.kind !== 'shaadi' : !jeevansathiShareLink) {
      setCandidateError(shaadi ? 'Enter a valid Shaadi.com profile link.' : 'Enter a valid Jeevansathi share link with a username parameter.');
      return;
    }
    setImporting(true);
    setImportSummary(null);
    try {
      const result = await onImportShareLink(link);
      setCandidateStore(result.store);
      setSelectedCandidateId(null);
      setSelectedCandidate(null);
      if (shaadi) setShaadiLinkInput('');
      else setJeevansathiShareInput('');
      setImportSummary({ imported: result.status === 'imported' ? 1 : 0, skipped: result.status === 'already-saved' ? 1 : 0, failures: [] });
    } catch (error) {
      setCandidateError(errorMessage(error));
    } finally {
      setImporting(false);
    }
  }

  async function reimportCandidate(candidateId: string, shareUrl: string) {
    setCandidateError('');
    setConfirmReimportId(null);
    setImporting(true);
    try {
      const result = await onImportShareLink(shareUrl, true);
      setCandidateStore(result.store);
      if (selectedCandidateId === candidateId) {
        setSelectedCandidateId(null);
        setSelectedCandidate(null);
      }
    } catch (error) {
      setCandidateError(errorMessage(error));
    } finally {
      setImporting(false);
    }
  }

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
  let rankings: ReturnType<typeof calculateMatchmakerCompatibility> = [];
  let rankingError = '';
  if (preferences && candidateStore) {
    try {
      rankings = calculateMatchmakerCompatibility(candidateStore.candidates, preferences.approvedVersions);
    } catch (error) {
      rankingError = errorMessage(error);
    }
  }

  const pendingAnalysis = rankings.filter((result) => result.needsAnalysis).length;
  const rankingPages = usePagination(rankings);
  const savedPages = usePagination(candidateStore?.candidates ?? []);
  const scrollToTop = () => { if (scrollRef.current) scrollRef.current.scrollTop = 0; };
  const rankingPager = (label: string) => <Pager label={label} pagination={rankingPages} onChange={scrollToTop} />;
  const savedPager = (label: string) => <Pager label={label} pagination={savedPages} onChange={scrollToTop} />;

  return (
    <Tabs value={page} onValueChange={(next) => { if (isMatchmakerPage(next)) navigateTo(next); }} orientation="vertical" className="flex h-full min-h-0 flex-1">
      <div className="w-40 shrink-0 overflow-y-auto border-r border-border px-3 py-8 sm:w-44 sm:py-10">
        <TabsList variant="vertical" aria-label="Matchmaker pages" className="flex-col">
          {Object.entries(MATCHMAKER_PAGES).map(([id, label]) => <TabsTrigger key={id} value={id}>{label}</TabsTrigger>)}
        </TabsList>
      </div>
      <Page title="Matchmaker" description="Your saved profiles, source evidence, and compatibility against your approved criteria." width="list" scrollRef={scrollRef}>
        {loadError && <p role="alert" className="mb-4 text-sm text-destructive">Could not load Matchmaker data: {loadError}</p>}
        {candidateError && <p role="alert" className="mb-4 text-sm text-destructive">{candidateError}</p>}

        <TabsContent value="rankings" keepMounted hidden={page !== 'rankings'} className="space-y-5">
        <Card size="lg" className="space-y-3">
          <SectionTitle size="sm">Compatibility rankings</SectionTitle>
          <p className="text-sm text-muted-foreground">Scores use your weighted preferences and how often each has evidence across saved profiles. Unknown preferences count as unmet. Only eligible profiles are ranked; these results are not yet saved as assessment history.</p>
          {rankingError && <p role="alert" className="text-sm text-destructive">Could not calculate rankings: {rankingError}</p>}
          {rankings.some((result) => result.provisional) && <p role="status" className="text-sm">Scores are provisional: {pendingAnalysis} of {rankings.length} profiles need analysis against your current weighted preferences. Until then, a new or reworded preference counts for little or nothing.</p>}
          {!rankingError && rankings.length === 0 && <p className="text-sm text-muted-foreground">Save and analyze profiles to see compatibility.</p>}
          {rankingPager('Rankings pagination, top')}
          {rankingPages.visible.map((result, index) => {
            const candidate = candidateStore?.candidates.find((item) => item.id === result.candidateId);
            if (!candidate) return null;
            return <Card key={result.candidateId} size="sm" className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">{result.eligibility === 'eligible' && result.score !== null ? `#${rankingPages.start + index + 1} · ` : ''}<CandidateName candidate={candidate} onOpenProfile={onOpenProfile} /> · {result.eligibility.replaceAll('-', ' ')}</p>
                <Button variant="outline" size="sm" disabled={busy || importing} aria-label={`Review ${candidate.displayName ?? `profile ${candidate.id}`}`} onClick={() => selectCandidate(candidate)}>Review</Button>
              </div>
              <p className="text-sm">{result.score === null ? 'Score unavailable' : `${result.score}/100${result.provisional ? ' (provisional)' : ''}`}{result.needsAnalysis ? ' · Needs analysis' : ''} · Evidence coverage: {result.evidenceCoverage.known}/{result.evidenceCoverage.total} weighted preferences</p>
              <details className="text-sm">
                <summary className="cursor-pointer">Why this result?</summary>
                <ul className="space-y-2 pt-2">{result.criteria.map((item) => <li key={item.criterion.id}>
                  <p>{item.criterion.label}: {item.finding.status.replaceAll('-', ' ')}{item.criterion.kind === 'weighted' ? ` · ${preferenceImportanceLabel(item.criterion.weight).toLowerCase()} × ${item.occurrence}/${item.population} profiles` : ''}</p>
                  <p className="text-muted-foreground">{item.finding.explanation}</p>
                  {item.criterion.kind === 'deal-breaker' && item.finding.status === 'possible-friction' && <p className="text-muted-foreground">Possible friction is not a confirmed contradiction. Reanalyze to clarify.</p>}
                  {item.finding.evidenceExcerpts.map((excerpt, excerptIndex) => <blockquote key={excerptIndex} className="border-l-2 border-border pl-3 text-muted-foreground">“{excerpt}”</blockquote>)}
                </li>)}</ul>
              </details>
            </Card>;
          })}
          {rankingPager('Rankings pagination, bottom')}
        </Card>

        <Card size="lg" tone="info" className="space-y-1">
          <SectionTitle size="sm">Matchmaking Strategist</SectionTitle>
          <p className="text-sm text-muted-foreground">The strategist accepts Compatibility Engine results only. Its comparison workflow is not connected yet.</p>
        </Card>
        </TabsContent>

        <TabsContent value="profile" keepMounted hidden={page !== 'profile'} className="space-y-5">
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
        </TabsContent>

        <TabsContent value="preferences" keepMounted hidden={page !== 'preferences'} className="space-y-5">
        {page === 'preferences' && <ModelStatusCard model={model} onRefresh={() => void refreshModelStatus()} />}
        <Card size="lg" className="space-y-4">
          <div>
            <SectionTitle size="sm">Preferences</SectionTitle>
            <p className="text-sm text-muted-foreground">Choose how important each preference is, not how likely it is. Deal-breakers are separate. Saving creates a proposal; only approval activates a new version.</p>
          </div>
          <details className="space-y-3 text-sm">
            <summary className="cursor-pointer">Browse suggested preferences</summary>
            <p className="text-muted-foreground">These are optional examples inspired by relationship research and common profile topics, not a ranking. Add only what you want and edit the wording to fit; nothing changes your approved criteria until you approve a proposal.</p>
            {PREFERENCE_SUGGESTIONS.map((group) => <div key={group.group} className="space-y-1">
              <SectionTitle as="h3" size="sm">{group.group}</SectionTitle>
              <ul className="space-y-1">{group.examples.map((example) => {
                const added = criteriaDraft.some((criterion) => criterion.label.trim().toLowerCase() === example.toLowerCase());
                return <li key={example} className="flex items-center justify-between gap-2">
                  <span>{example}</span>
                  <Button variant="outline" size="sm" aria-label={`Add example: ${example}`} disabled={added} onClick={() => setCriteriaDraft((items) => items.some((item) => item.label.trim().toLowerCase() === example.toLowerCase()) ? items : [...items, { id: crypto.randomUUID(), label: example, kind: 'weighted', weight: 3 }])}>{added ? 'Added' : 'Add'}</Button>
                </li>;
              })}</ul>
            </div>)}
          </details>
          {criteriaDraft.map((criterion, index) => <Card key={criterion.id} size="sm" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[minmax(10rem,1fr)_9rem_12rem_auto]">
            <Input aria-label={`Preference ${index + 1} label`} value={criterion.label} onChange={(event) => setCriteriaDraft((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, label: event.target.value } : item))} placeholder="What matters?" />
            <NativeSelect aria-label={`Preference ${index + 1} type`} size="sm" value={criterion.kind} onChange={(event) => {
              const kind = event.target.value as MatchmakerCriterion['kind'];
              setCriteriaDraft((items) => items.map((item, itemIndex) => itemIndex === index ? criterionWithKind(item, kind) : item));
            }}>
              <option value="deal-breaker">Deal-breaker</option><option value="weighted">Weighted</option><option value="flexible">Flexible</option>
            </NativeSelect>
            {criterion.kind === 'weighted' ? <NativeSelect aria-label={`Preference ${index + 1} importance`} size="sm" value={criterion.weight} onChange={(event) => setCriteriaDraft((items) => items.map((item, itemIndex) => itemIndex === index && item.kind === 'weighted' ? { ...item, weight: Number(event.target.value) } : item))}>
              {PREFERENCE_IMPORTANCE.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </NativeSelect>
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
            <p className="text-sm text-muted-foreground">Describe preferences to add. To request edits, select the existing criteria below. Gemma cannot approve changes.</p>
          </div>
          <Textarea
            aria-label="Preference request"
            rows={3}
            value={preferenceRequest}
            onChange={(event) => setPreferenceRequest(event.target.value)}
            placeholder="For example: living nearby matters more to me than I initially thought."
          />
          {currentPreferences && currentPreferences.criteria.length > 0 && <details className="space-y-2 text-sm">
            <summary className="cursor-pointer">Select existing criteria to edit (optional)</summary>
            <p className="text-muted-foreground">Only selected criteria can be changed; all other criteria stay as they are.</p>
            {currentPreferences.criteria.map((criterion) => <label key={criterion.id} className="flex items-start gap-2">
              <Checkbox aria-label={`Allow analyst to edit: ${criterion.label}`} disabled={busy} checked={editableCriterionIds.includes(criterion.id)} onChange={(event) => {
                const checked = event.target.checked;
                setEditableCriterionIds((ids) => checked ? [...ids, criterion.id] : ids.filter((id) => id !== criterion.id));
              }} />
              <span>{criterionLabel(criterion)}</span>
            </label>)}
          </details>}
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
              <CriteriaPreview criteria={activeProposal?.criteria ?? suggestion.criteria} isProposal={Boolean(activeProposal)} source={activeProposal?.source} baseCriteria={preferences?.approvedVersions.find((version) => version.id === activeProposal?.baseVersionId)?.criteria} />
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
            <Card key={proposal.id} size="sm" className="space-y-2">
              <p className="text-sm">Pending criteria proposal based on version {proposal.baseVersionId}: {proposal.rationale}</p>
              <CriteriaPreview criteria={proposal.criteria} isProposal source={proposal.source} baseCriteria={preferences?.approvedVersions.find((version) => version.id === proposal.baseVersionId)?.criteria} />
              <div className="flex gap-2">
                <Button size="sm" disabled={busy} onClick={() => void resolveProposal(proposal.id, 'approve')}>Approve</Button>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void resolveProposal(proposal.id, 'dismiss')}>Dismiss</Button>
              </div>
            </Card>
          ))}
        </Card>
        </TabsContent>

        <TabsContent value="review" keepMounted hidden={page !== 'review'} className="space-y-5">
        {page === 'review' && <ModelStatusCard model={model} onRefresh={() => void refreshModelStatus()} />}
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
              placeholder="Share link of one Jeevansathi profile"
              value={jeevansathiShareInput}
              onChange={(event) => setJeevansathiShareInput(event.target.value)}
            />
          )}
          {candidateSource === 'shaadi' && (
            <Input
              aria-label="Shaadi.com profile link"
              type="url"
              placeholder="Link of one Shaadi.com profile"
              value={shaadiLinkInput}
              onChange={(event) => setShaadiLinkInput(event.target.value)}
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {candidateSource === 'shaadi' && <Button disabled={busy || importing || !shaadiLinkInput.trim()} onClick={() => void importShareLink()}>
              {importing ? 'Importing…' : 'Import from profile link'}
            </Button>}
            {candidateSource === 'jeevansathi' && <Button disabled={busy || importing || !jeevansathiShareInput.trim()} onClick={() => void importShareLink()}>
              {importing ? 'Importing…' : 'Import from share link'}
            </Button>}
            <Button variant="outline" disabled={busy || importing} onClick={() => void importScreenshots()}>
              {importing ? 'Importing screenshots…' : 'Import profile screenshots'}
            </Button>
            <span className="text-xs text-muted-foreground">{jeevansathiShareLink
              ? 'Import the share link automatically, which reads the text from the page, or choose one PNG of that profile, which is read on this device with OCR.'
              : 'Choose multiple PNGs; the picker opens in Downloads/Matchmaker. Text is read on this device with OCR, and the site is taken from each file name.'}{!jeevansathiShareLink && candidateSource === 'jeevansathi' ? " For a screenshot from Jeevansathi Matches, paste that profile's share link in the share-link box first." : ''}</span>
          </div>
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
          {selectedCandidate && <CandidateAnalysis candidate={selectedCandidate} currentPreferenceVersionId={currentPreferences?.id} correctionDrafts={correctionDrafts} onCorrectionDraftChange={(factId, value) => setCorrectionDrafts((drafts) => ({ ...drafts, [factId]: value }))} onCorrectFact={(factId, value) => correctFact(factId, value)} />}
          <Button variant="outline" size="sm" onClick={() => navigateTo('saved')}>View saved profiles</Button>
        </Card>
        </TabsContent>

        <TabsContent value="saved" keepMounted hidden={page !== 'saved'} className="space-y-5">
        <Card size="lg" className="space-y-4">
          <div>
            <SectionTitle size="sm">Saved candidate profiles</SectionTitle>
            <p className="text-sm text-muted-foreground">Open a profile to review its evidence, or view its saved photos and source screenshot.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => navigateTo('review')}>Add or import profiles</Button>
            <Button variant="outline" size="sm" disabled={busy || importing || !candidateStore?.candidates.length} onClick={() => void updateNames()}>Update names</Button>
          </div>
          {namesSummary && <p role="status" className="text-sm">{namesSummary}</p>}
          {candidateStore?.candidates.length === 0 && <p className="text-sm text-muted-foreground">No saved profiles yet.</p>}
          {savedPager('Saved profiles pagination, top')}
          {savedPages.total > 0 && <div className="space-y-2">
            {savedPages.visible.map((candidate) => (
              <Card key={candidate.id} size="sm" className="space-y-1">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium"><CandidateName candidate={candidate} onOpenProfile={onOpenProfile} /></p>
                    <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {candidate.source.label}{candidate.source.reference ? ` · ${candidate.source.reference}` : ''}
                    </p>
                    {!candidateProfileUrl(candidate) && <p className="text-xs text-muted-foreground">No direct profile link saved.</p>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" disabled={busy || importing} onClick={() => selectCandidate(candidate)}>{candidate.analysis ? 'Select to review' : 'Select to analyze'}</Button>
                    {candidateLinkUrl(candidate) && (confirmSendId === candidate.id ? (
                      <>
                        <Button size="sm" disabled={busy || importing} onClick={() => { setConfirmSendId(null); void onSendRequest(candidateLinkUrl(candidate)!, candidate.id); }}>Confirm: send request</Button>
                        <Button variant="outline" size="sm" onClick={() => setConfirmSendId(null)}>Don't send</Button>
                      </>
                    ) : (
                      <Button size="sm" disabled={busy || importing} onClick={() => setConfirmSendId(candidate.id)}>Send request</Button>
                    ))}
                    {candidateLinkUrl(candidate) && (confirmReimportId === candidate.id ? (
                      <>
                        <Button size="sm" disabled={busy || importing} onClick={() => void reimportCandidate(candidate.id, candidateLinkUrl(candidate)!)}>Confirm re-import (clears analysis)</Button>
                        <Button variant="outline" size="sm" onClick={() => setConfirmReimportId(null)}>Keep current</Button>
                      </>
                    ) : (
                      <Button variant="outline" size="sm" disabled={busy || importing} onClick={() => setConfirmReimportId(candidate.id)}>Re-import</Button>
                    ))}
                    {confirmDeleteId === candidate.id ? (
                      <>
                        <Button variant="destructive" size="sm" disabled={busy || importing} onClick={() => void deleteCandidate(candidate.id)}>Confirm delete</Button>
                        <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmDeleteId(null)}>Cancel</Button>
                      </>
                    ) : (
                      <Button variant="outline" size="sm" disabled={busy || importing} onClick={() => setConfirmDeleteId(candidate.id)}>Delete</Button>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <details className="text-xs open:w-full">
                    <summary className="cursor-pointer text-muted-foreground">Read full captured profile</summary>
                    <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap font-sans text-xs">{candidate.originalProfile}</pre>
                  </details>
                  <CandidateScreenshotPreview key={candidate.evidenceRevision} candidate={candidate} />
                  <CandidateSourceHistory candidate={candidate} />
                </div>
              </Card>
            ))}
          </div>}
          {savedPager('Saved profiles pagination, bottom')}
        </Card>
        </TabsContent>

        <TabsContent value="ratings" keepMounted hidden={page !== 'ratings'} className="space-y-5">
          <MatchmakerPhotoRatings active={active && page === 'ratings'} />
        </TabsContent>
      </Page>
    </Tabs>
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
        {currentPreferenceVersionId && candidate.analysis.preferenceVersionId !== currentPreferenceVersionId ? ' · unchanged criteria can reuse these findings; changed criteria need reanalysis' : ''}
      </p>}
      {!candidate.analysis && <p className="text-sm text-muted-foreground">No completed analysis for this evidence revision. Retry analysis when Ollama is available.</p>}
      {candidate.analysis?.skippedEvidenceCount !== undefined && <p role="status" className="text-sm text-muted-foreground">
        Some facts or findings were not used because their quotes could not be verified against the saved profile. Criteria without verified quotes are marked unknown.
      </p>}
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
