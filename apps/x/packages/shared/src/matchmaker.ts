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

export type MatchmakerProfileFact = z.infer<typeof MatchmakerProfileFactSchema>;
export type MatchmakerCriterion = z.infer<typeof MatchmakerCriterionSchema>;
export type MatchmakerPreferenceVersion = z.infer<typeof MatchmakerPreferenceVersionSchema>;
export type MatchmakerPreferenceProposal = z.infer<typeof MatchmakerPreferenceProposalSchema>;
export type MatchmakerPreferenceState = z.infer<typeof MatchmakerPreferenceStateSchema>;
