import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatchmakerCriterion } from '@x/shared/dist/matchmaker.js';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rowboat-matchmaker-test-'));
  process.env.ROWBOAT_WORKDIR = tmpDir;
  vi.resetModules();
  vi.doMock('../knowledge/version_history.js', () => ({
    commitAll: vi.fn(async () => undefined),
    initRepo: vi.fn(async () => undefined),
  }));
  vi.doMock('../knowledge/deprecate_today_note.js', () => ({
    deprecateTodayNote: vi.fn(async () => undefined),
  }));
});

afterEach(async () => {
  delete process.env.ROWBOAT_WORKDIR;
  vi.doUnmock('../knowledge/version_history.js');
  vi.doUnmock('../knowledge/deprecate_today_note.js');
  vi.resetModules();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function loadPreferences() {
  return import('./preferences.js');
}

const criteria: MatchmakerCriterion[] = [
  { id: 'non-smoker', label: 'Non-smoker', kind: 'deal-breaker' },
  { id: 'shared-values', label: 'Shared values', kind: 'weighted', weight: 5 },
  { id: 'distance', label: 'Distance', kind: 'flexible', flexibility: 'Open to relocating' },
];

describe('matchmaker preference engine', () => {
  it('keeps profile facts separate and leaves proposals inactive until approval', async () => {
    const engine = await loadPreferences();
    engine.saveMatchmakerProfileFacts([{ id: 'location', label: 'Location', value: 'Chicago' }]);
    engine.proposeMatchmakerPreferences(engine.getApprovedPreferenceVersion().id, criteria, 'Initial criteria');

    expect(engine.getApprovedPreferenceVersion().criteria).toEqual([]);
    const pending = engine.loadMatchmakerPreferenceState();
    expect(pending.profile.facts).toEqual([{ id: 'location', label: 'Location', value: 'Chicago' }]);
    expect(pending.proposals[0]).toMatchObject({ status: 'proposed', criteria });

    const approved = engine.approveMatchmakerPreferenceProposal(pending.proposals[0].id);
    expect(engine.getApprovedPreferenceVersion()).toMatchObject({ version: 1, criteria });
    expect(approved.approvedVersions).toHaveLength(2);
    expect(approved.proposals[0].status).toBe('approved');
  });

  it('persists the approved version across module reloads', async () => {
    const engine = await loadPreferences();
    const proposal = engine.proposeMatchmakerPreferences(engine.getApprovedPreferenceVersion().id, criteria).proposals[0];
    engine.approveMatchmakerPreferenceProposal(proposal.id);

    vi.resetModules();
    const reloaded = await loadPreferences();
    expect(reloaded.getApprovedPreferenceVersion()).toMatchObject({ version: 1, criteria });
    expect(reloaded.loadMatchmakerPreferenceState().proposals[0].status).toBe('approved');
  });

  it('preserves approved snapshots when criteria and profile facts change', async () => {
    const engine = await loadPreferences();
    const first = engine.proposeMatchmakerPreferences(engine.getApprovedPreferenceVersion().id, criteria).proposals[0];
    engine.approveMatchmakerPreferenceProposal(first.id);
    const previous = engine.getApprovedPreferenceVersion();
    const changedCriteria: MatchmakerCriterion[] = [
      { id: 'shared-values', label: 'Shared values', kind: 'weighted', weight: 1 },
    ];
    const second = engine.proposeMatchmakerPreferences(previous.id, changedCriteria).proposals[1];
    engine.approveMatchmakerPreferenceProposal(second.id);
    engine.saveMatchmakerProfileFacts([{ id: 'location', label: 'Location', value: 'Seattle' }]);

    const state = engine.loadMatchmakerPreferenceState();
    expect(state.approvedVersions[1]).toEqual(previous);
    expect(engine.getApprovedPreferenceVersion()).toMatchObject({ version: 2, criteria: changedCriteria });
  });

  it('refuses to approve a proposal based on a superseded version', async () => {
    const engine = await loadPreferences();
    const baseVersionId = engine.getApprovedPreferenceVersion().id;
    const first = engine.proposeMatchmakerPreferences(baseVersionId, criteria).proposals[0];
    const stale = engine.proposeMatchmakerPreferences(baseVersionId, []).proposals[1];
    engine.approveMatchmakerPreferenceProposal(first.id);

    expect(() => engine.approveMatchmakerPreferenceProposal(stale.id)).toThrow(/outdated/);
    expect(engine.getApprovedPreferenceVersion().version).toBe(1);
    expect(engine.loadMatchmakerPreferenceState().proposals[1].status).toBe('proposed');
  });

  it('dismisses a proposal without changing approved preferences', async () => {
    const engine = await loadPreferences();
    const proposal = engine.proposeMatchmakerPreferences(engine.getApprovedPreferenceVersion().id, criteria).proposals[0];

    const dismissed = engine.dismissMatchmakerPreferenceProposal(proposal.id);
    expect(dismissed.proposals[0].status).toBe('dismissed');
    expect(engine.getApprovedPreferenceVersion().criteria).toEqual([]);
  });

  it('rejects weighted preferences outside the supported range', async () => {
    const engine = await loadPreferences();
    expect(() => engine.proposeMatchmakerPreferences(engine.getApprovedPreferenceVersion().id, [
      { id: 'values', label: 'Shared values', kind: 'weighted', weight: 0 },
    ])).toThrow();
  });

  it('keeps the original base when a proposal is saved after another approval', async () => {
    const engine = await loadPreferences();
    const original = engine.getApprovedPreferenceVersion();
    const first = engine.proposeMatchmakerPreferences(original.id, criteria).proposals[0];
    engine.approveMatchmakerPreferenceProposal(first.id);

    const delayed = engine.proposeMatchmakerPreferences(original.id, []).proposals[1];
    expect(delayed.baseVersionId).toBe(original.id);
    expect(() => engine.approveMatchmakerPreferenceProposal(delayed.id)).toThrow(/outdated/);
    expect(engine.getApprovedPreferenceVersion()).toMatchObject({ version: 1, criteria });
    expect(engine.loadMatchmakerPreferenceState().approvedVersions[0]).toEqual(original);
  });

  it('rejects proposals with an unknown base version or blank flexibility', async () => {
    const engine = await loadPreferences();
    expect(() => engine.proposeMatchmakerPreferences('unknown', criteria)).toThrow(/version not found/);
    expect(() => engine.proposeMatchmakerPreferences(engine.getApprovedPreferenceVersion().id, [
      { id: 'distance', label: 'Distance', kind: 'flexible', flexibility: '  ' },
    ])).toThrow(/Flexibility is required/);
    expect(engine.loadMatchmakerPreferenceState().proposals).toEqual([]);
  });

  it('enforces analyst edit scope both when saving and approving', async () => {
    const engine = await loadPreferences();
    const first = engine.proposeMatchmakerPreferences('preferences-0', criteria).proposals[0];
    engine.approveMatchmakerPreferenceProposal(first.id);
    const base = engine.getApprovedPreferenceVersion();
    const opts = { source: 'analyst' as const, editableCriterionIds: ['shared-values'] };
    const edited = criteria.map((criterion) => criterion.id === 'shared-values' && criterion.kind === 'weighted' ? { ...criterion, weight: 4 } : criterion);
    expect(() => engine.proposeMatchmakerPreferences(base.id, edited.slice(1), undefined, opts)).toThrow(/remove or reorder/);
    expect(() => engine.proposeMatchmakerPreferences(base.id, [{ ...criteria[0], label: 'Changed' }, ...edited.slice(1)], undefined, opts)).toThrow(/not selected/);
    const proposed = engine.proposeMatchmakerPreferences(base.id, [...edited, { id: 'new', label: 'Enjoys hiking', kind: 'weighted', weight: 3 }], undefined, opts);
    const pending = proposed.proposals.at(-1)!;
    const file = path.join(tmpDir, 'config', 'matchmaker-preferences.json');
    const disk = JSON.parse(await fs.readFile(file, 'utf8'));
    disk.proposals.at(-1).criteria[0].label = 'Changed after saving';
    await fs.writeFile(file, JSON.stringify(disk));
    expect(() => engine.approveMatchmakerPreferenceProposal(pending.id)).toThrow(/not selected/);
    expect(engine.getApprovedPreferenceVersion().criteria).toEqual(criteria);
  });
});
