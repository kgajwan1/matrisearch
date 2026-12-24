import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ModelMessage } from 'ai';
import {
  MatchmakerCandidateAnalysisSchema,
  MatchmakerCandidateFactSchema,
  MatchmakerCandidateQuestionSchema,
  MatchmakerCandidateSchema,
  MatchmakerPreferenceSuggestionSchema,
  MatchmakerStrategistCandidateSchema,
  MatchmakerStrategistRecommendationSchema,
  matchmakerSourceFromProfileUrl,
  type MatchmakerCandidate,
  type MatchmakerCandidateAnalysis,
  type MatchmakerCandidateStore,
  type MatchmakerPreferenceProposal,
  type MatchmakerPreferenceState,
  type MatchmakerPreferenceSuggestion,
  type MatchmakerStrategistCandidate,
  type MatchmakerStrategistRecommendation,
} from '@x/shared/dist/matchmaker.js';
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

export async function runMatchmakerPreferenceAnalyst(request: string): Promise<{
  suggestion: MatchmakerPreferenceSuggestion;
  proposal?: MatchmakerPreferenceProposal;
  state: MatchmakerPreferenceState;
}> {
  if (!request.trim()) throw new Error('Describe what you want to clarify or change first.');
  const state = preferencesStore.loadMatchmakerPreferenceState();
  const active = state.approvedVersions[state.approvedVersions.length - 1];
  const generatedSuggestion = await generateStructured({
    subUseCase: 'matchmaker_preference_analyst',
    system: [
      'You are the Preference Analyst for a private, local-first matchmaking workspace.',
      'Help clarify the user’s stated partner preferences and propose explicit criteria changes.',
      'Do not approve changes. Do not infer partner requirements from profile facts. Preserve criteria not implicated by the request.',
      'Ask concise clarifying questions when the request is ambiguous. Return complete replacement criteria and a specific rationale.',
      'Deal-breakers are binary criteria, weighted criteria use integer weights 1–5, and flexible criteria include a plain-language flexibility.',
    ].join(' '),
    prompt: JSON.stringify({
      userRequest: request,
      profileFacts: state.profile.facts,
      activeVersion: active,
    }),
    schema: MatchmakerPreferenceSuggestionSchema,
  });

  const reusedIds = new Set<string>();
  const suggestion = MatchmakerPreferenceSuggestionSchema.parse({
    ...generatedSuggestion,
    criteria: generatedSuggestion.criteria.map((criterion) => {
      const existing = active.criteria.find((current) =>
        !reusedIds.has(current.id) && current.label === criterion.label && current.kind === criterion.kind,
      );
      if (!existing) return criterion;
      reusedIds.add(existing.id);
      return { ...criterion, id: existing.id };
    }),
  });

  const ids = suggestion.criteria.map((criterion) => criterion.id);
  if (new Set(ids).size !== ids.length) throw new Error('Preference Analyst returned duplicate criterion IDs; please retry.');

  const unchanged = JSON.stringify(suggestion.criteria) === JSON.stringify(active.criteria);
  if (unchanged) return { suggestion, state };

  const nextState = preferencesStore.proposeMatchmakerPreferences(active.id, suggestion.criteria, suggestion.rationale);
  const proposal = nextState.proposals[nextState.proposals.length - 1];
  return { suggestion, proposal, state: nextState };
}

function requireEvidenceExcerpt(profile: string, excerpt: string): void {
  if (!profile.includes(excerpt)) {
    throw new Error('Candidate Analyst returned an excerpt that does not exactly match the supplied profile; no evidence was saved.');
  }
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
  const result = await generateStructured({
    subUseCase: 'matchmaker_candidate_analyst',
    system: [
      'You are the Candidate Analyst. Extract only claims supported by the supplied candidate profile.',
      'Always extract explicit profile attributes even when there are no approved criteria; criteria only determine findings.',
      'Every fact and finding must cite an exact, verbatim source excerpt. Never infer an answer from silence.',
      'For each approved criterion, report alignment, possible friction, or unknown. Missing/ambiguous evidence is unknown, not a mismatch.',
      'Do not calculate or suggest a compatibility score. Do not use information outside the profile.',
    ].join(' '),
    prompt: JSON.stringify({ profile: candidate.originalProfile, approvedCriteria: active.criteria }),
    schema: CandidateAnalysisOutputSchema,
  });

  const criterionIds = new Set(active.criteria.map((criterion) => criterion.id));
  for (const fact of result.facts) requireEvidenceExcerpt(candidate.originalProfile, fact.sourceExcerpt);
  for (const finding of result.findings) {
    if (!criterionIds.has(finding.criterionId)) throw new Error(`Candidate Analyst referenced an unknown criterion: ${finding.criterionId}`);
    for (const excerpt of finding.evidenceExcerpts) requireEvidenceExcerpt(candidate.originalProfile, excerpt);
    if (finding.status !== 'unknown' && finding.evidenceExcerpts.length === 0) {
      throw new Error('Candidate Analyst returned an alignment finding without cited evidence.');
    }
  }
  if (result.findings.length !== active.criteria.length
    || new Set(result.findings.map((finding) => finding.criterionId)).size !== result.findings.length) {
    throw new Error('Candidate Analyst did not return exactly one finding for each approved criterion.');
  }

  const facts = result.facts.map((fact) => MatchmakerCandidateFactSchema.parse({ id: randomUUID(), ...fact }));
  const unansweredQuestions = result.unansweredQuestions.map((question) => MatchmakerCandidateQuestionSchema.parse({ id: randomUUID(), question }));
  const analysis = MatchmakerCandidateAnalysisSchema.parse({ preferenceVersionId: active.id, findings: result.findings });
  const nextStore = candidatesStore.saveMatchmakerCandidateEvidence(candidate.id, { facts, unansweredQuestions, analysis });
  const updatedCandidate = nextStore.candidates.find((item) => item.id === candidate.id);
  if (!updatedCandidate) throw new Error(`Candidate disappeared after analysis: ${candidate.id}`);
  return { candidate: MatchmakerCandidateSchema.parse(updatedCandidate), analysis, store: nextStore };
}

export async function importMatchmakerCandidateScreenshot(input: {
  url: string;
  image: Uint8Array;
}): Promise<{ candidate: MatchmakerCandidate; store: MatchmakerCandidateStore }> {
  const source = matchmakerSourceFromProfileUrl(input.url);
  if (!source) throw new Error('Automatic Matchmaker intake only supports profile pages from Jeevansathi and Shaadi.com.');
  if (input.image.length === 0) throw new Error('The browser screenshot is empty.');
  const currentStore = candidatesStore.loadMatchmakerCandidateStore();
  const existingCandidate = currentStore.candidates.find((candidate) => candidate.source.reference === source.reference);
  if (existingCandidate) return { candidate: existingCandidate, store: currentStore };

  const imageBase64 = Buffer.from(input.image).toString('base64');
  const result = await generateStructured({
    subUseCase: 'matchmaker_profile_screenshot_transcription',
    system: [
      'Transcribe the visible candidate profile in the supplied screenshot into plain text.',
      'Preserve names, labels, values, and wording as shown. Do not infer, summarize, or add information.',
      'Exclude browser chrome, site navigation, advertisements, and unrelated profiles.',
      'If no candidate profile is clearly visible, return an empty profileText.',
    ].join(' '),
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'Transcribe the visible candidate profile from this screenshot.' },
        { type: 'file', data: imageBase64, mediaType: 'image/png' },
      ],
    }],
    schema: z.object({ profileText: z.string() }),
  });
  if (!result.profileText.trim()) throw new Error('No candidate profile text was detected in the screenshot.');

  const candidate = candidatesStore.createMatchmakerCandidate({
    originalProfile: result.profileText,
    source,
    screenshot: input.image,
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
