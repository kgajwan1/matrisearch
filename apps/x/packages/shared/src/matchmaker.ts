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
});

export const MatchmakerCandidateSchema = z.object({
  id: z.string().min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  originalProfile: z.string().min(1),
  source: MatchmakerCandidateSourceSchema,
  evidenceRevision: z.number().int().positive(),
  facts: z.array(MatchmakerCandidateFactSchema),
  unansweredQuestions: z.array(MatchmakerCandidateQuestionSchema),
  evidenceRevisions: z.array(MatchmakerCandidateEvidenceRevisionSchema).min(1),
  corrections: z.array(MatchmakerCandidateCorrectionSchema),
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
export type MatchmakerCandidateCorrection = z.infer<typeof MatchmakerCandidateCorrectionSchema>;
export type MatchmakerCandidateEvidenceRevision = z.infer<typeof MatchmakerCandidateEvidenceRevisionSchema>;
export type MatchmakerCandidate = z.infer<typeof MatchmakerCandidateSchema>;
export type MatchmakerCandidateAssessment = z.infer<typeof MatchmakerCandidateAssessmentSchema>;
export type MatchmakerReviewDecision = z.infer<typeof MatchmakerReviewDecisionSchema>;
export type MatchmakerReviewFeedback = z.infer<typeof MatchmakerReviewFeedbackSchema>;
export type MatchmakerCandidateStore = z.infer<typeof MatchmakerCandidateStoreSchema>;
