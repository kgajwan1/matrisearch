import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ModelMessage } from 'ai';
import {
  MatchmakerCandidateAnalysisSchema,
  MatchmakerCandidateFactSchema,
  MatchmakerCandidateQuestionSchema,
  MatchmakerCandidateSchema,
  MatchmakerCriterionSchema,
  MatchmakerPreferenceSuggestionSchema,
  MatchmakerStrategistCandidateSchema,
  MatchmakerStrategistRecommendationSchema,
  matchmakerSourceFromProfileUrl,
  type MatchmakerCandidate,
  type MatchmakerCandidateAnalysis,
  type MatchmakerCandidateFinding,
  type MatchmakerCandidateStore,
  type MatchmakerPreferenceProposal,
  type MatchmakerPreferenceState,
  type MatchmakerPreferenceSuggestion,
  type MatchmakerStrategistCandidate,
  type MatchmakerStrategistRecommendation,
} from '@x/shared/dist/matchmaker.js';
import { matchmakerCandidateNameFromText } from '@x/shared/dist/matchmaker-ocr.js';
import { captureLlmUsage } from '../analytics/usage.js';
import container from '../di/container.js';
import { createLanguageModel } from '../models/models.js';
import { resolveProviderConfig } from '../models/defaults.js';
import { directCallReasoningOptions } from '../models/reasoning.js';
import { generateObjectSafe } from '../models/structured.js';
import type { IModelConfigRepo } from '../models/repo.js';
import { withUseCase } from '../analytics/use_case.js';
import * as candidatesStore from './candidates.js';
import * as preferencesStore from './preferences.js';

const CandidateAnalysisOutputSchema = z.object({
  facts: z.array(z.object({
    label: z.string().min(1),
    value: z.string(),
    sourceExcerpt: z.string().min(1),
  })),
  unansweredQuestions: z.array(z.string().min(1)),
  findings: MatchmakerCandidateAnalysisSchema.shape.findings,
});

const PreferenceAnalystOutputSchema = z.object({
  additions: z.array(MatchmakerCriterionSchema),
  updates: z.array(MatchmakerCriterionSchema),
  rationale: z.string().min(1),
  clarifyingQuestions: z.array(z.string().min(1)),
});

const MatchmakerModelStatusSchema = z.object({
  ready: z.boolean(),
  model: z.string().optional(),
  message: z.string().optional(),
});
export type MatchmakerModelStatus = z.infer<typeof MatchmakerModelStatusSchema>;

type MatchmakerModel = {
  id: string;
  effort?: 'low' | 'medium' | 'high';
  provider: Awaited<ReturnType<typeof resolveProviderConfig>>;
};

async function configuredGemma(): Promise<MatchmakerModel> {
  const repo = container.resolve<IModelConfigRepo>('modelConfigRepo');
  const config = await repo.getConfig();
  const selection = config.assistantModel;
  if (!selection) {
    throw new Error('Choose your local Gemma model as the Assistant model in Settings → Models.');
  }
  if (selection.provider !== 'ollama' || !selection.model.toLowerCase().includes('gemma')) {
    throw new Error('Matchmaker agents require an Ollama Gemma model selected as the Assistant model in Settings → Models.');
  }
  const provider = config.providers[selection.provider];
  if (!provider || provider.flavor !== 'ollama') {
    throw new Error('Ollama is not connected. Add it in Settings → Models, then select your Gemma model as the Assistant model.');
  }
  const endpoint = new URL(provider.baseURL ?? 'http://localhost:11434');
  const hostname = endpoint.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!['http:', 'https:'].includes(endpoint.protocol) || !['localhost', '127.0.0.1', '::1'].includes(hostname)) {
    throw new Error('Matchmaker agents only send candidate data to a loopback Ollama endpoint on this device.');
  }
  return { id: selection.model, effort: selection.effort, provider };
}

export async function getMatchmakerModelStatus(): Promise<MatchmakerModelStatus> {
  try {
    const model = await configuredGemma();
    return MatchmakerModelStatusSchema.parse({ ready: true, model: model.id });
  } catch (error) {
    return MatchmakerModelStatusSchema.parse({
      ready: false,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

async function generateStructured<T>(input: {
  subUseCase: string;
  system: string;
  prompt?: string;
  messages?: ModelMessage[];
  schema: z.ZodType<T>;
}) {
  if (input.prompt === undefined && input.messages === undefined) {
    throw new Error('Structured Matchmaker generation requires a prompt or messages.');
  }
  const promptInput: { prompt: string } | { messages: ModelMessage[] } = input.messages
    ? { messages: input.messages }
    : { prompt: input.prompt ?? '' };
  const selected = await configuredGemma();
  const model = createLanguageModel(selected.provider, selected.id);
  const generateOptions = await directCallReasoningOptions(selected.provider.flavor, selected.id, selected.effort ?? 'low');
  const result = await withUseCase({ useCase: 'copilot_chat', subUseCase: input.subUseCase }, () =>
    generateObjectSafe({
      model,
      system: input.system,
      ...promptInput,
      schema: input.schema,
      retry: true,
      generateOptions,
    }),
  );
  captureLlmUsage({
    useCase: 'copilot_chat',
    subUseCase: input.subUseCase,
    agentName: input.subUseCase,
    model: selected.id,
    provider: 'ollama',
    usage: result.usage,
  });
  return result.object;
}

export async function runMatchmakerPreferenceAnalyst(request: string, editableCriterionIds: string[] = []): Promise<{
  suggestion: MatchmakerPreferenceSuggestion;
  proposal?: MatchmakerPreferenceProposal;
  state: MatchmakerPreferenceState;
}> {
  if (!request.trim()) throw new Error('Describe what you want to clarify or change first.');
  const state = preferencesStore.loadMatchmakerPreferenceState();
  const active = state.approvedVersions[state.approvedVersions.length - 1];
  const editableIds = new Set(editableCriterionIds);
  if (editableIds.size !== editableCriterionIds.length || editableCriterionIds.some((id) => !active.criteria.some((criterion) => criterion.id === id))) {
    throw new Error('Select existing criteria from the current approved version before requesting edits.');
  }
  const generatedSuggestion = await generateStructured({
    subUseCase: 'matchmaker_preference_analyst',
    system: [
      'You are the Preference Analyst for a private, local-first matchmaking workspace.',
      'Help clarify the user’s stated partner preferences and propose additions or explicitly requested edits.',
      'Do not approve changes or infer partner requirements from profile facts.',
      'Return only new criteria in additions, and only explicitly requested updates to existing criteria whose IDs appear in editableCriterionIds in updates. Preserve those IDs exactly.',
      'Never return the full existing list, remove criteria, edit an unselected criterion, or add a duplicate of an existing criterion.',
      'If a requested edit is not selected, ask the user to select it. Ask concise clarifying questions when the request is ambiguous.',
      'Deal-breakers are binary criteria, weighted criteria use integer weights 1–5, and flexible criteria include a plain-language flexibility.',
    ].join(' '),
    prompt: JSON.stringify({
      userRequest: request,
      profileFacts: state.profile.facts,
      activeVersion: active,
      editableCriterionIds,
    }),
    schema: PreferenceAnalystOutputSchema,
  });

  const updates = new Map<string, z.infer<typeof MatchmakerCriterionSchema>>();
  for (const criterion of generatedSuggestion.updates) {
    if (!editableIds.has(criterion.id) || updates.has(criterion.id)) {
      throw new Error('Preference Analyst proposed an unselected or duplicate edit; select the criterion to edit and retry. No proposal was saved.');
    }
    if (!criterion.label.trim()) throw new Error('Preference Analyst returned an empty criterion; no proposal was saved.');
    updates.set(criterion.id, criterion);
  }
  const criteria = active.criteria.map((criterion) => updates.get(criterion.id) ?? criterion);
  const labels = new Set(criteria.map((criterion) => criterion.label.trim().replace(/\s+/g, ' ').toLowerCase()));
  for (const criterion of generatedSuggestion.additions) {
    const label = criterion.label.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!label || labels.has(label)) {
      throw new Error('Preference Analyst returned an empty or duplicate criterion; select an existing criterion to edit it.');
    }
    labels.add(label);
    criteria.push({ ...criterion, id: randomUUID() });
  }
  const suggestion = MatchmakerPreferenceSuggestionSchema.parse({
    criteria,
    rationale: generatedSuggestion.rationale,
    clarifyingQuestions: generatedSuggestion.clarifyingQuestions,
  });

  const unchanged = JSON.stringify(suggestion.criteria) === JSON.stringify(active.criteria);
  if (unchanged) return { suggestion, state };

  const nextState = preferencesStore.proposeMatchmakerPreferences(active.id, suggestion.criteria, suggestion.rationale, { source: 'analyst', editableCriterionIds });
  const proposal = nextState.proposals[nextState.proposals.length - 1];
  return { suggestion, proposal, state: nextState };
}

function resolveEvidenceExcerpt(profile: string, excerpt: string): string | undefined {
  const quote = excerpt.trim();
  if (quote && profile.includes(quote)) return quote;
  // OCR line breaks (2026-12-26): tolerate whitespace changes but save the original quote.
  if (quote) {
    const pattern = quote.split(/\s+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
    const match = profile.match(new RegExp(pattern));
    if (match) return match[0];
  }
}

// 2026-12-27 (review): the analyst reads the captured text, so without this a
// re-analysis or re-import would undo what the user corrected by hand. Fact ids
// change on every analysis; corrections are followed by label and value.
function activeCandidateCorrections(candidate: MatchmakerCandidate) {
  const history = candidate.evidenceRevisions.flatMap((revision) => revision.facts);
  const active: Array<{ label: string; replaced: string[]; value: string; sourceExcerpt: string }> = [];
  for (const correction of candidate.corrections) {
    const fact = history.find((item) => item.id === correction.factId);
    if (!fact) continue;
    const earlier = active.find((item) => item.label === fact.label && item.value === correction.originalValue);
    if (earlier) {
      earlier.replaced.push(earlier.value);
      earlier.value = correction.correctedValue;
    } else {
      active.push({ label: fact.label, replaced: [correction.originalValue], value: correction.correctedValue, sourceExcerpt: fact.sourceExcerpt });
    }
  }
  return active;
}

function applyCandidateCorrections(facts: MatchmakerCandidate['facts'], corrections: ReturnType<typeof activeCandidateCorrections>) {
  const result = [...facts];
  for (const correction of corrections) {
    const sameLabel = result.filter((fact) => fact.label.toLowerCase() === correction.label.toLowerCase());
    const match = sameLabel.find((fact) => fact.value === correction.value || correction.replaced.includes(fact.value))
      ?? (sameLabel.length === 1 ? sameLabel[0] : undefined);
    if (match) result[result.indexOf(match)] = { ...match, value: correction.value };
    else result.push({ id: randomUUID(), label: correction.label, value: correction.value, sourceExcerpt: correction.sourceExcerpt });
  }
  return result;
}

export async function runMatchmakerCandidateAnalyst(candidateId: string): Promise<{
  candidate: MatchmakerCandidate;
  analysis: MatchmakerCandidateAnalysis;
  store: MatchmakerCandidateStore;
}> {
  const store = candidatesStore.loadMatchmakerCandidateStore();
  const candidate = store.candidates.find((item) => item.id === candidateId);
  if (!candidate) throw new Error(`Matchmaker candidate not found: ${candidateId}`);

  const preferenceState = preferencesStore.loadMatchmakerPreferenceState();
  const active = preferenceState.approvedVersions[preferenceState.approvedVersions.length - 1];
  const corrections = activeCandidateCorrections(candidate);
  const profile = corrections.length === 0 ? candidate.originalProfile : [
    candidate.originalProfile,
    '',
    'Corrections confirmed by the user. Where they disagree with the text above, the correction is right:',
    ...corrections.map((correction) => `${correction.label}: ${correction.value}`),
  ].join('\n');
  const result = await generateStructured({
    subUseCase: 'matchmaker_candidate_analyst',
    system: [
      'You are the Candidate Analyst. Extract only claims supported by the supplied candidate profile.',
      'Always extract explicit profile attributes even when there are no approved criteria; criteria only determine findings.',
      'Cite short, contiguous quotes copied exactly from the profile, without paraphrasing or ellipses. Omit facts without a quote. Never infer an answer from silence.',
      'For each approved criterion, report alignment, possible friction, contradiction, or unknown.',
      'Use contradiction only when the cited evidence clearly contradicts the criterion. Possible friction is not a confirmed contradiction. Missing or ambiguous evidence is unknown.',
      'Do not calculate or suggest a compatibility score. Do not use information outside the profile.',
    ].join(' '),
    prompt: JSON.stringify({ profile, approvedCriteria: active.criteria }),
    schema: CandidateAnalysisOutputSchema,
  });
  const { facts, findings, unansweredQuestions, skippedEvidenceCount } = groundCandidateEvidence(profile, active.criteria.map((criterion) => criterion.id), result);
  if (skippedEvidenceCount > 0 && facts.length === 0 && !findings.some((finding) => finding.evidenceExcerpts.length > 0)) {
    throw new Error('Candidate Analyst could not verify any quotes against the saved profile. Prior evidence was not changed. Review the captured text and retry.');
  }
  const analysis = MatchmakerCandidateAnalysisSchema.parse({
    preferenceVersionId: active.id,
    findings,
    ...(skippedEvidenceCount > 0 && { skippedEvidenceCount }),
  });
  const nextStore = candidatesStore.saveMatchmakerCandidateEvidence(candidate.id, { facts: applyCandidateCorrections(facts, corrections), unansweredQuestions, analysis });
  const updatedCandidate = nextStore.candidates.find((item) => item.id === candidate.id);
  if (!updatedCandidate) throw new Error(`Candidate disappeared after analysis: ${candidate.id}`);
  return { candidate: MatchmakerCandidateSchema.parse(updatedCandidate), analysis, store: nextStore };
}

function groundCandidateEvidence(profile: string, approvedCriterionIds: string[], result: z.infer<typeof CandidateAnalysisOutputSchema>) {
  const criterionIds = new Set(approvedCriterionIds);
  let skippedEvidenceCount = 0;
  const facts = result.facts.flatMap((fact) => {
    const sourceExcerpt = resolveEvidenceExcerpt(profile, fact.sourceExcerpt);
    if (sourceExcerpt === undefined) {
      skippedEvidenceCount++;
      return [];
    }
    return [MatchmakerCandidateFactSchema.parse({ ...fact, id: randomUUID(), sourceExcerpt })];
  });
  // 2026-12-24: the local model sometimes returns a finding for a criterion that
  // does not exist (e.g. "N/A") or skips one. Failing the whole analysis threw
  // away good facts, so unmatched findings are discarded and any criterion left
  // without a finding is recorded as "unknown" — the same rule the analyst is
  // given for missing evidence, never a guessed alignment or mismatch.
  const findings: MatchmakerCandidateFinding[] = [];
  for (const finding of result.findings) {
    if (!criterionIds.has(finding.criterionId) || findings.some((kept) => kept.criterionId === finding.criterionId)) continue;
    const evidenceExcerpts = finding.evidenceExcerpts.map((excerpt) => resolveEvidenceExcerpt(profile, excerpt));
    if (evidenceExcerpts.some((excerpt) => excerpt === undefined) || (finding.status !== 'unknown' && evidenceExcerpts.length === 0)) {
      skippedEvidenceCount++;
      findings.push({ criterionId: finding.criterionId, status: 'unknown', explanation: 'The analyst did not provide verifiable evidence for this criterion.', evidenceExcerpts: [] });
      continue;
    }
    findings.push({ ...finding, evidenceExcerpts: evidenceExcerpts.filter((excerpt) => excerpt !== undefined) });
  }
  for (const criterionId of criterionIds) {
    if (!findings.some((finding) => finding.criterionId === criterionId)) {
      findings.push({ criterionId, status: 'unknown', explanation: 'The analyst returned no usable finding for this criterion.', evidenceExcerpts: [] });
    }
  }

  const unansweredQuestions = result.unansweredQuestions.map((question) => MatchmakerCandidateQuestionSchema.parse({ id: randomUUID(), question }));
  return { facts, findings, unansweredQuestions, skippedEvidenceCount };
}

// 2026-12-24: profile text now comes from on-device OCR (done by the caller),
// not Gemma. Gemma invented a different person's profile when shown a tall
// full-page capture; OCR can only return text that is in the pixels.
export function findMatchmakerCandidateBySourceReference(reference: string): MatchmakerCandidate | undefined {
  return candidatesStore.loadMatchmakerCandidateStore().candidates.find((candidate) => candidate.source.reference === reference);
}

export async function importMatchmakerCandidateScreenshot(input: {
  url: string;
  image: Uint8Array;
  profileText: string;
  photos?: candidatesStore.MatchmakerCandidatePhotoInput[];
}): Promise<{ candidate: MatchmakerCandidate; store: MatchmakerCandidateStore }> {
  const source = matchmakerSourceFromProfileUrl(input.url);
  if (!source) throw new Error('Automatic Matchmaker intake only supports profile pages from Jeevansathi and Shaadi.com.');
  return importMatchmakerCandidateProfile({ source, profileText: input.profileText, image: input.image, photos: input.photos });
}

export async function importMatchmakerCandidateProfile(input: {
  source: MatchmakerCandidate['source'];
  profileText: string;
  image: Uint8Array;
  photos?: candidatesStore.MatchmakerCandidatePhotoInput[];
}): Promise<{ candidate: MatchmakerCandidate; store: MatchmakerCandidateStore }> {
  const source = MatchmakerCandidateSchema.shape.source.parse(input.source);
  if (input.image.length === 0) throw new Error('The profile screenshot is empty.');
  const existing = source.reference ? findMatchmakerCandidateBySourceReference(source.reference) : undefined;
  if (existing) return { candidate: existing, store: candidatesStore.loadMatchmakerCandidateStore() };
  if (!input.profileText.trim()) throw new Error('No candidate profile text was detected in the screenshot.');

  const candidate = candidatesStore.createMatchmakerCandidate({
    originalProfile: input.profileText,
    source,
    displayName: matchmakerCandidateNameFromText(input.profileText) ?? undefined,
    screenshot: input.image,
    photos: input.photos,
  });
  return { candidate, store: candidatesStore.loadMatchmakerCandidateStore() };
}

export async function runMatchmakerStrategist(
  rawCandidates: MatchmakerStrategistCandidate[],
): Promise<MatchmakerStrategistRecommendation> {
  const input = rawCandidates.map((candidate) => MatchmakerStrategistCandidateSchema.parse(candidate));
  if (new Set(input.map((candidate) => candidate.candidateId)).size !== input.length) {
    throw new Error('Strategist input contains duplicate candidate IDs.');
  }
  if (input.length === 0) return { nextCandidateId: null, comparisons: [] };

  const recommendation = await generateStructured({
    subUseCase: 'matchmaker_strategist',
    system: [
      'You are the Matchmaking Strategist. Compare candidates using only the supplied Compatibility Engine results.',
      'Recommend the next eligible candidate to review and explain the meaningful differences among candidates.',
      'Do not create, change, normalize, or restate numeric scores. Never recommend a mismatch; candidates needing clarification are not eligible until clarified.',
      'Return only candidate IDs from the supplied results. A null nextCandidateId means nobody is currently eligible.',
    ].join(' '),
    prompt: JSON.stringify({ compatibilityResults: input }),
    schema: MatchmakerStrategistRecommendationSchema,
  });

  const byId = new Map(input.map((candidate) => [candidate.candidateId, candidate]));
  if (recommendation.nextCandidateId && byId.get(recommendation.nextCandidateId)?.eligibility !== 'eligible') {
    throw new Error('Strategist selected a candidate who is not eligible; no recommendation was returned.');
  }
  const comparisonIds = recommendation.comparisons.map((comparison) => comparison.candidateId);
  if (new Set(comparisonIds).size !== comparisonIds.length || comparisonIds.some((id) => !byId.has(id))) {
    throw new Error('Strategist returned invalid candidate references; no recommendation was returned.');
  }
  return recommendation;
}
