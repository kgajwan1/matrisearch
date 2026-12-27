import { describe, expect, it } from 'vitest';
import type { MatchmakerCandidate, MatchmakerCandidateFinding, MatchmakerCriterion, MatchmakerPreferenceVersion } from '@x/shared/dist/matchmaker.js';
import { calculateMatchmakerCompatibility } from '@x/shared/dist/matchmaker-compatibility.js';

const createdAt = '2026-12-25T00:00:00.000Z';
const criteria: MatchmakerCriterion[] = [
  { id: 'required', label: 'Required', kind: 'deal-breaker' },
  { id: 'rare', label: 'Rare', kind: 'weighted', weight: 2 },
  { id: 'common', label: 'Common', kind: 'weighted', weight: 3 },
];
const version: MatchmakerPreferenceVersion = { id: 'v1', version: 1, createdAt, criteria };

function finding(criterionId: string, status: MatchmakerCandidateFinding['status']): MatchmakerCandidateFinding {
  return { criterionId, status, explanation: status, evidenceExcerpts: status === 'unknown' ? [] : ['Evidence'] };
}

function candidate(id: string, findings?: MatchmakerCandidateFinding[]): MatchmakerCandidate {
  const analysis = findings && { preferenceVersionId: version.id, findings };
  return {
    id, createdAt, updatedAt: createdAt, originalProfile: 'Evidence',
    source: { kind: 'manual', label: 'Manual' }, evidenceRevision: 1, facts: [], unansweredQuestions: [],
    ...(analysis ? { analysis } : {}),
    evidenceRevisions: [{ revision: 1, createdAt, facts: [], unansweredQuestions: [], ...(analysis ? { analysis } : {}) }],
    corrections: [],
  };
}

describe('matchmaker compatibility', () => {
  it('requires an explicit contradiction and keeps friction and missing evidence unresolved', () => {
    const input = [
      candidate('eligible', [finding('required', 'alignment'), finding('rare', 'alignment')]),
      candidate('mismatch', [finding('required', 'contradiction')]),
      candidate('ambiguous', [finding('required', 'possible-friction')]),
      candidate('missing'),
    ];
    const results = calculateMatchmakerCompatibility(input, [version]);
    expect(Object.fromEntries(results.map((result) => [result.candidateId, result.eligibility]))).toEqual({
      eligible: 'eligible', mismatch: 'mismatch', ambiguous: 'needs-clarification', missing: 'needs-clarification',
    });
    expect(results[0].criteria[0].finding.evidenceExcerpts).toEqual(['Evidence']);
  });

  it('multiplies chosen weights by prevalence across all saved profiles and counts unknowns as unmet', () => {
    const input = Array.from({ length: 100 }, (_, index) => candidate(String(index).padStart(3, '0'), [
      finding('required', 'alignment'),
      ...(index < 10 ? [finding('rare', index === 0 ? 'alignment' : 'possible-friction')] : []),
      ...(index < 90 ? [finding('common', index === 0 ? 'possible-friction' : 'alignment')] : []),
    ]));
    const results = calculateMatchmakerCompatibility(input, [version]);
    const first = results.find((result) => result.candidateId === '000')!;
    expect(first.criteria.find((item) => item.criterion.id === 'rare')).toMatchObject({ occurrence: 10, population: 100, effectiveWeight: 0.2 });
    expect(first.criteria.find((item) => item.criterion.id === 'common')).toMatchObject({ occurrence: 90, population: 100, effectiveWeight: 2.7 });
    expect(first.score).toBe(7);
    expect(first.evidenceCoverage).toEqual({ known: 2, total: 2 });
    const unknown = results.find((result) => result.candidateId === '099')!;
    expect(unknown.score).toBe(0);
    expect(unknown.evidenceCoverage).toEqual({ known: 0, total: 2 });
    expect(results[0].candidateId).not.toBe('000');
    const withNewProfile = calculateMatchmakerCompatibility([...input, candidate('new')], [version]);
    expect(withNewProfile.find((result) => result.candidateId === '000')?.criteria[1]).toMatchObject({ occurrence: 10, population: 101, effectiveWeight: 20 / 101 });
  });

  it('reuses findings for weight changes but not changed criterion meanings or evidence revisions', () => {
    const input = [candidate('one', [finding('required', 'alignment'), finding('rare', 'alignment'), finding('common', 'possible-friction')])];
    const reweighted: MatchmakerPreferenceVersion = {
      ...version, id: 'v2', version: 2,
      criteria: criteria.map((item) => item.id === 'rare' && item.kind === 'weighted' ? { ...item, weight: 5 } : item),
    };
    expect(calculateMatchmakerCompatibility(input, [version])[0].score).toBe(40);
    expect(calculateMatchmakerCompatibility(input, [version, reweighted])[0]).toMatchObject({ preferenceVersionId: 'v2', score: 63, evidenceRevision: 1 });
    const changed: MatchmakerPreferenceVersion = {
      ...reweighted, id: 'v3', version: 3,
      criteria: reweighted.criteria.map((item) => item.id === 'required' ? { ...item, label: 'Different requirement' } : item),
    };
    expect(calculateMatchmakerCompatibility(input, [version, reweighted, changed])[0].eligibility).toBe('needs-clarification');
    const corrected = { ...input[0], evidenceRevision: 2, analysis: undefined };
    expect(calculateMatchmakerCompatibility([corrected], [version])[0]).toMatchObject({ eligibility: 'needs-clarification', score: null, evidenceCoverage: { known: 0, total: 2 } });
  });

  it('marks scores provisional until every profile is analyzed against current weighted criteria', () => {
    const analyzed = candidate('one', [finding('required', 'alignment'), finding('rare', 'possible-friction'), finding('common', 'alignment')]);
    expect(calculateMatchmakerCompatibility([analyzed], [version])[0]).toMatchObject({ score: 60, needsAnalysis: false, provisional: false });
    const reworded: MatchmakerPreferenceVersion = {
      ...version, id: 'v2', version: 2,
      criteria: criteria.map((item) => item.id === 'rare' ? { ...item, label: 'Reworded' } : item),
    };
    expect(calculateMatchmakerCompatibility([analyzed], [version, reworded])[0]).toMatchObject({ score: 100, needsAnalysis: true, provisional: true });
    const results = calculateMatchmakerCompatibility([analyzed, candidate('two')], [version]);
    expect(results.map((result) => [result.candidateId, result.needsAnalysis, result.provisional]))
      .toEqual([['one', false, true], ['two', true, true]]);
  });

  it('does not treat unsupported or absent citations as evidence', () => {
    const unsupported = candidate('one', [
      { ...finding('required', 'contradiction'), evidenceExcerpts: ['Invented'] },
      { ...finding('rare', 'alignment'), evidenceExcerpts: [] },
    ]);
    expect(calculateMatchmakerCompatibility([unsupported], [version])[0]).toMatchObject({
      eligibility: 'needs-clarification', score: null, evidenceCoverage: { known: 0, total: 2 },
    });
  });
});
