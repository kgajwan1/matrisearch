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
    engine.proposeMatchmakerPreferences(criteria, 'Initial criteria');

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
    const proposal = engine.proposeMatchmakerPreferences(criteria).proposals[0];
    engine.approveMatchmakerPreferenceProposal(proposal.id);

    vi.resetModules();
    const reloaded = await loadPreferences();
    expect(reloaded.getApprovedPreferenceVersion()).toMatchObject({ version: 1, criteria });
    expect(reloaded.loadMatchmakerPreferenceState().proposals[0].status).toBe('approved');
  });

  it('refuses to approve a proposal based on a superseded version', async () => {
    const engine = await loadPreferences();
    const first = engine.proposeMatchmakerPreferences(criteria).proposals[0];
    const stale = engine.proposeMatchmakerPreferences([]).proposals[1];
    engine.approveMatchmakerPreferenceProposal(first.id);

    expect(() => engine.approveMatchmakerPreferenceProposal(stale.id)).toThrow(/outdated/);
    expect(engine.getApprovedPreferenceVersion().version).toBe(1);
    expect(engine.loadMatchmakerPreferenceState().proposals[1].status).toBe('proposed');
  });

  it('dismisses a proposal without changing approved preferences', async () => {
    const engine = await loadPreferences();
    const proposal = engine.proposeMatchmakerPreferences(criteria).proposals[0];

    const dismissed = engine.dismissMatchmakerPreferenceProposal(proposal.id);
    expect(dismissed.proposals[0].status).toBe('dismissed');
    expect(engine.getApprovedPreferenceVersion().criteria).toEqual([]);
  });

  it('rejects weighted preferences outside the supported range', async () => {
    const engine = await loadPreferences();
    expect(() => engine.proposeMatchmakerPreferences([
      { id: 'values', label: 'Shared values', kind: 'weighted', weight: 0 },
    ])).toThrow();
  });
});
