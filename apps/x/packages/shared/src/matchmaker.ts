import { z } from 'zod';

const CriterionBase = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
});

export const MatchmakerProfileFactSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  value: z.string(),
});

export const MatchmakerCriterionSchema = z.discriminatedUnion('kind', [
  CriterionBase.extend({ kind: z.literal('deal-breaker') }),
  CriterionBase.extend({ kind: z.literal('weighted'), weight: z.number().int().min(1).max(5) }),
  CriterionBase.extend({ kind: z.literal('flexible'), flexibility: z.string().refine((value) => value.trim().length > 0, 'Flexibility is required') }),
]);

export const MatchmakerPreferenceVersionSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  criteria: z.array(MatchmakerCriterionSchema),
  sourceProposalId: z.string().optional(),
});

export const MatchmakerPreferenceProposalSchema = z.object({
  id: z.string().min(1),
  baseVersionId: z.string().min(1),
  createdAt: z.string().datetime(),
  criteria: z.array(MatchmakerCriterionSchema),
  source: z.enum(['analyst', 'manual']).optional(),
  editableCriterionIds: z.array(z.string().min(1)).optional(),
  rationale: z.string().optional(),
  status: z.enum(['proposed', 'approved', 'dismissed']),
  resolvedAt: z.string().datetime().optional(),
});

export const MatchmakerPreferenceStateSchema = z.object({
  schemaVersion: z.literal(1),
  profile: z.object({
    facts: z.array(MatchmakerProfileFactSchema),
    updatedAt: z.string().datetime().optional(),
  }),
  approvedVersions: z.array(MatchmakerPreferenceVersionSchema).min(1),
  proposals: z.array(MatchmakerPreferenceProposalSchema),
});

export const MatchmakerCandidateSourceSchema = z.object({
  kind: z.string().min(1),
  label: z.string().min(1),
  reference: z.string().optional(),
  // 2026-12-24: where the profile was linked from, kept as provenance only;
  // `reference` is the stable identity used for deduplication.
  url: z.string().optional(),
});

export const MatchmakerCandidateFactSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  value: z.string(),
  sourceExcerpt: z.string().min(1),
});

export const MatchmakerCandidateQuestionSchema = z.object({
  id: z.string().min(1),
  question: z.string().min(1),
});

export const MatchmakerCandidateFindingSchema = z.object({
  criterionId: z.string().min(1),
  status: z.enum(['alignment', 'possible-friction', 'contradiction', 'unknown']),
  explanation: z.string().min(1),
  evidenceExcerpts: z.array(z.string().min(1)),
});

export const MatchmakerCandidateAnalysisSchema = z.object({
  preferenceVersionId: z.string().min(1),
  findings: z.array(MatchmakerCandidateFindingSchema),
  skippedEvidenceCount: z.number().int().positive().optional(),
});

export const MatchmakerCandidateCorrectionSchema = z.object({
  id: z.string().min(1),
  factId: z.string().min(1),
  originalValue: z.string(),
  correctedValue: z.string(),
  createdAt: z.string().datetime(),
});

export const MatchmakerCandidateEvidenceRevisionSchema = z.object({
  revision: z.number().int().positive(),
  createdAt: z.string().datetime(),
  facts: z.array(MatchmakerCandidateFactSchema),
  unansweredQuestions: z.array(MatchmakerCandidateQuestionSchema),
  analysis: MatchmakerCandidateAnalysisSchema.optional(),
});

export const MatchmakerCandidateSourceHistorySchema = z.object({
  archivedAt: z.string().datetime(),
  evidenceRevision: z.number().int().positive(),
  originalProfile: z.string().min(1),
  source: MatchmakerCandidateSourceSchema,
  sourceScreenshotPath: z.string().min(1).optional(),
});

export const MatchmakerCandidateSchema = z.object({
  id: z.string().min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  originalProfile: z.string().min(1),
  source: MatchmakerCandidateSourceSchema,
  sourceScreenshotPath: z.string().min(1).optional(),
  sourceHistory: z.array(MatchmakerCandidateSourceHistorySchema).optional(),
  // Short name for the card, derived separately from the (never edited) original text.
  displayName: z.string().min(1).optional(),
  // The person's profile photos (relative to the work dir), in gallery order.
  photoPaths: z.array(z.string().min(1)).optional(),
  evidenceRevision: z.number().int().positive(),
  facts: z.array(MatchmakerCandidateFactSchema),
  unansweredQuestions: z.array(MatchmakerCandidateQuestionSchema),
  analysis: MatchmakerCandidateAnalysisSchema.optional(),
  evidenceRevisions: z.array(MatchmakerCandidateEvidenceRevisionSchema).min(1),
  corrections: z.array(MatchmakerCandidateCorrectionSchema),
});

export const MatchmakerPreferenceSuggestionSchema = z.object({
  criteria: z.array(MatchmakerCriterionSchema),
  rationale: z.string().min(1),
  clarifyingQuestions: z.array(z.string().min(1)),
});

export const MatchmakerStrategistCandidateSchema = z.object({
  candidateId: z.string().min(1),
  displayName: z.string().min(1),
  score: z.number().min(0).max(100),
  eligibility: z.enum(['eligible', 'mismatch', 'needs-clarification']),
  assessment: z.string(),
});

export const MatchmakerStrategistRecommendationSchema = z.object({
  nextCandidateId: z.string().min(1).nullable(),
  comparisons: z.array(z.object({
    candidateId: z.string().min(1),
    rationale: z.string().min(1),
  })),
});

export const MatchmakerCandidateAssessmentSchema = z.object({
  id: z.string().min(1),
  candidateId: z.string().min(1),
  evidenceRevision: z.number().int().positive(),
  preferenceVersionId: z.string().min(1),
  createdAt: z.string().datetime(),
  score: z.number().min(0).max(100),
  summary: z.string(),
});

export const MatchmakerReviewDecisionSchema = z.object({
  id: z.string().min(1),
  candidateId: z.string().min(1),
  decision: z.enum(['shortlist', 'pass', 'revisit']),
  createdAt: z.string().datetime(),
});

export const MatchmakerReviewFeedbackSchema = z.object({
  id: z.string().min(1),
  reviewDecisionId: z.string().min(1),
  createdAt: z.string().datetime(),
  note: z.string().refine((value) => value.trim().length > 0, 'Feedback is required'),
});

export const MatchmakerCandidateStoreSchema = z.object({
  schemaVersion: z.literal(1),
  candidates: z.array(MatchmakerCandidateSchema),
  assessments: z.array(MatchmakerCandidateAssessmentSchema),
  reviewDecisions: z.array(MatchmakerReviewDecisionSchema),
  feedback: z.array(MatchmakerReviewFeedbackSchema),
});

export type MatchmakerProfileFact = z.infer<typeof MatchmakerProfileFactSchema>;
export type MatchmakerCriterion = z.infer<typeof MatchmakerCriterionSchema>;
export type MatchmakerPreferenceVersion = z.infer<typeof MatchmakerPreferenceVersionSchema>;
export type MatchmakerPreferenceProposal = z.infer<typeof MatchmakerPreferenceProposalSchema>;
export type MatchmakerPreferenceState = z.infer<typeof MatchmakerPreferenceStateSchema>;
export type MatchmakerCandidateSource = z.infer<typeof MatchmakerCandidateSourceSchema>;
export type MatchmakerCandidateFact = z.infer<typeof MatchmakerCandidateFactSchema>;
export type MatchmakerCandidateQuestion = z.infer<typeof MatchmakerCandidateQuestionSchema>;
export type MatchmakerCandidateFinding = z.infer<typeof MatchmakerCandidateFindingSchema>;
export type MatchmakerCandidateAnalysis = z.infer<typeof MatchmakerCandidateAnalysisSchema>;
export type MatchmakerCandidateCorrection = z.infer<typeof MatchmakerCandidateCorrectionSchema>;
export type MatchmakerCandidateEvidenceRevision = z.infer<typeof MatchmakerCandidateEvidenceRevisionSchema>;
export type MatchmakerCandidate = z.infer<typeof MatchmakerCandidateSchema>;
export type MatchmakerPreferenceSuggestion = z.infer<typeof MatchmakerPreferenceSuggestionSchema>;
export type MatchmakerStrategistCandidate = z.infer<typeof MatchmakerStrategistCandidateSchema>;
export type MatchmakerStrategistRecommendation = z.infer<typeof MatchmakerStrategistRecommendationSchema>;
export type MatchmakerCandidateAssessment = z.infer<typeof MatchmakerCandidateAssessmentSchema>;
export type MatchmakerReviewDecision = z.infer<typeof MatchmakerReviewDecisionSchema>;
export type MatchmakerReviewFeedback = z.infer<typeof MatchmakerReviewFeedbackSchema>;
export type MatchmakerCandidateStore = z.infer<typeof MatchmakerCandidateStoreSchema>;

// 2026-12-24: the same person is linked with different tracking parameters
// (evt_ref, pg_searchresults_id...), so a profile's identity is its
// profileid when it has one. Used for dedupe, file names and the saved source.
export function matchmakerProfileId(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    const id = url.searchParams.get('profileid') ?? url.searchParams.get('profile_id');
    // The site emits the literal string "undefined" for cards it failed to fill.
    return id && /^[A-Za-z0-9]{6,}$/.test(id) && !/^(undefined|null|nan)$/i.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function matchmakerCanonicalProfileUrl(rawUrl: string): string {
  const id = matchmakerProfileId(rawUrl);
  if (!id) return rawUrl;
  const url = new URL(rawUrl);
  return `${url.origin}${url.pathname}?profileid=${id}`;
}

// Capture files are named `<site>-<profileid>.png`; the site prefix tells the
// importer which platform a file came from, so it never trusts a dropdown.
export function matchmakerSourceKindFromFileName(fileName: string): 'shaadi' | 'jeevansathi' | null {
  const prefix = /^(shaadi|jeevansathi)-/i.exec(fileName)?.[1].toLowerCase();
  return prefix === 'shaadi' || prefix === 'jeevansathi' ? prefix : null;
}

// 2026-12-24: the Jeevansathi matches viewer keeps the same URL as candidates
// change. Only the user-provided share link can identify a screenshot from it.
// 2026-12-24 (review fix): the share link is identified by its `username`
// parameter on a jeevansathi.com page, not by a hardcoded path or username
// shape: the only samples we had were test fixtures, so a stricter rule would
// reject real links. The viewer URL has no `username`, so it is still refused.
export function matchmakerJeevansathiShareReference(rawUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !/^(www\.)?jeevansathi\.com$/.test(url.hostname)
    || url.port || url.username || url.password) return null;
  const [username, ...duplicates] = url.searchParams.getAll('username');
  if (!username || duplicates.length || !/^[A-Za-z0-9_-]{4,}$/.test(username) || /^(undefined|null|nan)$/i.test(username)) return null;
  return `https://www.jeevansathi.com${url.pathname}?username=${username}`;
}

// 2026-12-24 (review): the same person's share link can differ in path, so
// deduplication keys on the link's `username` alone and the link is kept as
// provenance. This is its OWN namespace, separate from the Matches viewer's
// `ID - …` references: nobody has verified that a share-link username equals
// the card ID, and a wrong merge would silently skip a different person (a
// duplicate across the two is visible and harmless). Merge them only once
// that is confirmed. The importer and the import form both call this one
// function so they cannot disagree about which links are valid.
export function matchmakerJeevansathiShareIdentity(rawUrl: string): string | null {
  const link = matchmakerJeevansathiShareReference(rawUrl);
  const username = link ? new URL(link).searchParams.get('username') : null;
  return username ? `jeevansathi-share:${username}` : null;
}

// 2026-12-24: the Jeevansathi Matches viewer is a swipe carousel at one URL
// (/mymatches/profile) with no per-profile link, so URL-based capture cannot
// work there. Observed on the live page: each card prints a visible
// `ID - XXXX` label, which is the only stable identity, so it becomes the
// reference. Decision with the user: auto-import only, no carousel automation.
export function isMatchmakerJeevansathiViewerUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return url.protocol === 'https:' && /^(www\.)?jeevansathi\.com$/.test(url.hostname) && /^\/mymatches\/profile\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

export function matchmakerJeevansathiViewerReference(profileId: string): string | null {
  const id = profileId.trim();
  if (!/^[A-Za-z0-9]{4,}$/.test(id) || /^(undefined|null|nan)$/i.test(id)) return null;
  return `https://www.jeevansathi.com/mymatches/profile?id=${id.toUpperCase()}`;
}

export function matchmakerSourceFromProfileUrl(rawUrl: string): MatchmakerCandidateSource | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;

  const hostname = url.hostname.toLowerCase();
  const jeevansathi = hostname === 'jeevansathi.com' || hostname.endsWith('.jeevansathi.com');
  const shaadi = hostname === 'shaadi.com' || hostname.endsWith('.shaadi.com');
  if (!jeevansathi && !shaadi) return null;

  const pathname = url.pathname.toLowerCase();
  const profileIdInUrl = Array.from(url.searchParams.keys())
    .some((key) => ['profileid', 'profile_id'].includes(key.toLowerCase()))
    || /(?:^|\/)profileid(?:\/|$)/.test(pathname);
  const jeevansathiProfile = jeevansathi
    && /^\/(?:profile\/|p\/)?matrimonial(?:-matrimony)?-[^/]+\/?$/.test(pathname);
  const shaadiReservedProfileRoutes = new Set([
    'edit', 'login', 'me', 'my-profile', 'my-shaadi', 'registration', 'requests', 'response', 'search', 'search.php', 'settings',
  ]);
  const shaadiProfile = shaadi && (
    profileIdInUrl
    || (pathname.startsWith('/profile/') && !shaadiReservedProfileRoutes.has(pathname.split('/')[2] ?? ''))
  );
  if (!jeevansathiProfile && !shaadiProfile) return null;

  return jeevansathi
    ? { kind: 'jeevansathi', label: 'Jeevansathi profile screenshot', reference: matchmakerCanonicalProfileUrl(url.href) }
    : { kind: 'shaadi', label: 'Shaadi.com profile screenshot', reference: matchmakerCanonicalProfileUrl(url.href) };
}
