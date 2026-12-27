import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  MatchmakerCriterionSchema,
  MatchmakerPreferenceStateSchema,
  type MatchmakerCriterion,
  type MatchmakerPreferenceState,
  type MatchmakerProfileFact,
} from '@x/shared/dist/matchmaker.js';
import { WorkDir } from '../config/config.js';

const STORE_PATH = path.join(WorkDir, 'config', 'matchmaker-preferences.json');
const EMPTY_STATE: MatchmakerPreferenceState = {
  schemaVersion: 1,
  profile: { facts: [] },
  approvedVersions: [{
    id: 'preferences-0',
    version: 0,
    createdAt: '1970-01-01T00:00:00.000Z',
    criteria: [],
  }],
  proposals: [],
};

function readState(): MatchmakerPreferenceState {
  try {
    return MatchmakerPreferenceStateSchema.parse(JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return structuredClone(EMPTY_STATE);
    throw error;
  }
}

function writeState(state: MatchmakerPreferenceState): MatchmakerPreferenceState {
  const validated = MatchmakerPreferenceStateSchema.parse(state);
  fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true, mode: 0o700 });
  const tempPath = `${STORE_PATH}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(validated, null, 2), { mode: 0o600 });
    fs.renameSync(tempPath, STORE_PATH);
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    throw error;
  }
  return validated;
}

function currentVersion(state: MatchmakerPreferenceState) {
  return state.approvedVersions[state.approvedVersions.length - 1];
}

export function loadMatchmakerPreferenceState(): MatchmakerPreferenceState {
  return readState();
}

export function getApprovedPreferenceVersion() {
  return currentVersion(readState());
}

export function saveMatchmakerProfileFacts(facts: MatchmakerProfileFact[]): MatchmakerPreferenceState {
  const state = readState();
  state.profile = { facts, updatedAt: new Date().toISOString() };
  return writeState(state);
}

function validateAnalystProposal(
  base: MatchmakerCriterion[],
  criteria: MatchmakerCriterion[],
  editableCriterionIds: string[],
): void {
  const editable = new Set(editableCriterionIds);
  if (editable.size !== editableCriterionIds.length || editableCriterionIds.some((id) => !base.some((item) => item.id === id))) {
    throw new Error('Analyst edit selection contains duplicate or unknown criteria.');
  }
  if (new Set(criteria.map((criterion) => criterion.id)).size !== criteria.length) {
    throw new Error('Analyst proposal contains duplicate criterion IDs.');
  }
  for (const [index, previous] of base.entries()) {
    const next = criteria[index];
    if (!next || next.id !== previous.id) throw new Error('Analyst proposals cannot remove or reorder existing criteria.');
    if (!editable.has(previous.id) && JSON.stringify(next) !== JSON.stringify(previous)) {
      throw new Error('Analyst proposal changes a criterion that was not selected for editing.');
    }
  }
}

export function proposeMatchmakerPreferences(
  baseVersionId: string,
  criteria: MatchmakerCriterion[],
  rationale?: string,
  options?: { source: 'analyst'; editableCriterionIds: string[] },
): MatchmakerPreferenceState {
  const state = readState();
  const base = state.approvedVersions.find((version) => version.id === baseVersionId);
  if (!base) {
    throw new Error(`Approved preference version not found: ${baseVersionId}`);
  }
  const validatedCriteria = criteria.map((criterion) => MatchmakerCriterionSchema.parse(criterion));
  if (options) validateAnalystProposal(base.criteria, validatedCriteria, options.editableCriterionIds);
  state.proposals.push({
    id: randomUUID(),
    baseVersionId,
    createdAt: new Date().toISOString(),
    criteria: validatedCriteria,
    source: options?.source ?? 'manual',
    ...(options ? { editableCriterionIds: options.editableCriterionIds } : {}),
    ...(rationale === undefined ? {} : { rationale }),
    status: 'proposed',
  });
  return writeState(state);
}

export function approveMatchmakerPreferenceProposal(proposalId: string): MatchmakerPreferenceState {
  const state = readState();
  const proposal = state.proposals.find((candidate) => candidate.id === proposalId);
  if (!proposal) throw new Error(`Preference proposal not found: ${proposalId}`);
  if (proposal.status !== 'proposed') throw new Error(`Preference proposal is already ${proposal.status}`);

  const previous = currentVersion(state);
  if (proposal.baseVersionId !== previous.id) {
    throw new Error('Preference proposal is based on an outdated approved version');
  }
  if (proposal.source === 'analyst') {
    validateAnalystProposal(previous.criteria, proposal.criteria, proposal.editableCriterionIds ?? []);
  }

  const resolvedAt = new Date().toISOString();
  state.approvedVersions.push({
    id: randomUUID(),
    version: previous.version + 1,
    createdAt: resolvedAt,
    criteria: proposal.criteria,
    sourceProposalId: proposal.id,
  });
  proposal.status = 'approved';
  proposal.resolvedAt = resolvedAt;
  return writeState(state);
}

export function dismissMatchmakerPreferenceProposal(proposalId: string): MatchmakerPreferenceState {
  const state = readState();
  const proposal = state.proposals.find((candidate) => candidate.id === proposalId);
  if (!proposal) throw new Error(`Preference proposal not found: ${proposalId}`);
  if (proposal.status !== 'proposed') throw new Error(`Preference proposal is already ${proposal.status}`);
  proposal.status = 'dismissed';
  proposal.resolvedAt = new Date().toISOString();
  return writeState(state);
}
