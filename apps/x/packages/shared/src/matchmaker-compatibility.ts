import type {
  MatchmakerCandidate,
  MatchmakerCandidateFinding,
  MatchmakerCriterion,
  MatchmakerPreferenceVersion,
} from './matchmaker.js';

export interface MatchmakerCompatibilityCriterion {
  criterion: MatchmakerCriterion;
  finding: MatchmakerCandidateFinding;
  occurrence: number;
  population: number;
  effectiveWeight: number | null;
}

export interface MatchmakerCompatibilityResult {
  candidateId: string;
  evidenceRevision: number;
  preferenceVersionId: string;
  eligibility: 'eligible' | 'mismatch' | 'needs-clarification';
  score: number | null;
  /** This profile has a weighted criterion it was never analyzed against. */
  needsAnalysis: boolean;
  /** Some profile needs analysis, so every score may still move. */
  provisional: boolean;
  evidenceCoverage: { known: number; total: number };
  criteria: MatchmakerCompatibilityCriterion[];
}

function sameMeaning(a: MatchmakerCriterion, b: MatchmakerCriterion): boolean {
  return a.id === b.id && a.kind === b.kind && a.label === b.label
    && (a.kind !== 'flexible' || (b.kind === 'flexible' && a.flexibility === b.flexibility));
}

function findingFor(
  candidate: MatchmakerCandidate,
  criterion: MatchmakerCriterion,
  versions: MatchmakerPreferenceVersion[],
): { finding: MatchmakerCandidateFinding; analyzed: boolean } {
  const analysis = candidate.analysis;
  const previousCriterion = versions.find((version) => version.id === analysis?.preferenceVersionId)
    ?.criteria.find((item) => item.id === criterion.id);
  const finding = analysis?.findings.find((item) => item.criterionId === criterion.id);
  if (previousCriterion && sameMeaning(previousCriterion, criterion) && finding
    && (finding.status === 'unknown' || (finding.evidenceExcerpts.length > 0
      && finding.evidenceExcerpts.every((excerpt) => candidate.originalProfile.includes(excerpt))))) {
    return { finding, analyzed: true };
  }
  return {
    finding: { criterionId: criterion.id, status: 'unknown', explanation: 'No current evidence is available for this criterion.', evidenceExcerpts: [] },
    analyzed: false,
  };
}

export function calculateMatchmakerCompatibility(
  candidates: MatchmakerCandidate[],
  versions: MatchmakerPreferenceVersion[],
): MatchmakerCompatibilityResult[] {
  const active = versions.at(-1);
  if (!active) throw new Error('An approved preference version is required.');
  if (new Set(active.criteria.map((criterion) => criterion.id)).size !== active.criteria.length) {
    throw new Error('Approved criteria contain duplicate IDs.');
  }
  if (new Set(candidates.map((candidate) => candidate.id)).size !== candidates.length) {
    throw new Error('Candidate store contains duplicate IDs.');
  }

  const assessed = candidates.map((candidate) => active.criteria.map((criterion) => findingFor(candidate, criterion, versions)));
  const occurrences = active.criteria.map((_, index) => assessed.filter((row) => row[index].finding.status !== 'unknown').length);
  // 2026-12-25 (review fix): a reworded criterion loses its findings, so its
  // effective weight falls to zero and the other preferences can jump to 100.
  // Scores stay visible but are marked provisional until every profile has been
  // analyzed against every weighted criterion. "Analyzed, found nothing" counts.
  const needsAnalysis = assessed.map((row) => row.some((item, index) => active.criteria[index].kind === 'weighted' && !item.analyzed));
  const provisional = needsAnalysis.includes(true);
  const results = candidates.map((candidate, candidateIndex): MatchmakerCompatibilityResult => {
    const criteria = active.criteria.map((criterion, index): MatchmakerCompatibilityCriterion => ({
      criterion,
      finding: assessed[candidateIndex][index].finding,
      occurrence: occurrences[index],
      population: candidates.length,
      effectiveWeight: criterion.kind === 'weighted' ? criterion.weight * occurrences[index] / candidates.length : null,
    }));
    const dealBreakers = criteria.filter((item) => item.criterion.kind === 'deal-breaker');
    const eligibility = dealBreakers.some((item) => item.finding.status === 'contradiction')
      ? 'mismatch'
      : dealBreakers.some((item) => item.finding.status !== 'alignment')
        ? 'needs-clarification'
        : 'eligible';
    const weighted = criteria.filter((item) => item.effectiveWeight !== null);
    const totalWeight = weighted.reduce((total, item) => total + (item.effectiveWeight ?? 0), 0);
    const alignedWeight = weighted.reduce((total, item) => total + (item.finding.status === 'alignment' ? (item.effectiveWeight ?? 0) : 0), 0);
    return {
      candidateId: candidate.id,
      evidenceRevision: candidate.evidenceRevision,
      preferenceVersionId: active.id,
      eligibility,
      score: totalWeight ? Math.round(100 * alignedWeight / totalWeight) : null,
      needsAnalysis: needsAnalysis[candidateIndex],
      provisional,
      evidenceCoverage: { known: weighted.filter((item) => item.finding.status !== 'unknown').length, total: weighted.length },
      criteria,
    };
  });

  const order = { eligible: 0, 'needs-clarification': 1, mismatch: 2 };
  return results.sort((a, b) => order[a.eligibility] - order[b.eligibility]
    || (b.score ?? -1) - (a.score ?? -1)
    || a.candidateId.localeCompare(b.candidateId));
}
