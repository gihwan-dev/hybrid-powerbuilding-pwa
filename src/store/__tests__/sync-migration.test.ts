import { describe, expect, it } from 'vitest';
import { DEFAULT_SYNC_META } from '../../domain/ai-plan';
import { DEFAULT_USER_PROFILE } from '../../domain/routine-model-a';
import {
  getOrCreateDeviceId,
  loadGitHubSyncConfig,
  saveGitHubSyncConfig,
} from '../../services/github-sync-storage';
import {
  CORRUPTED_BACKUP_KEY,
  STORAGE_KEY,
  createWorkoutStore,
} from '../workout-store';

function createMemoryStorage(initial?: Record<string, string>): Storage {
  const map = new Map<string, string>(
    initial ? Object.entries(initial) : [],
  );
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

const LEGACY_PERSISTED_STATE = {
  schemaVersion: 1,
  isDemoMode: false,
  currentCycleWeek: 3,
  selectedDayOverride: null,
  pendingCnsTrimForDay: null,
  userProfile: DEFAULT_USER_PROFILE,
  weightLogs: [],
  f45Logs: [
    {
      id: 'f45_legacy_1',
      dateISO: '2026-11-20',
      dayKey: 'fri',
      classTitle: 'F45 하이브리드',
      rpe: 8,
      lowerBodyImpact: 'medium',
    },
  ],
  recoveryLogs: [],
  activeSession: null,
  lastCompletedSummary: null,
  settings: {
    soundEnabled: true,
    vibrationEnabled: false,
    geminiApiKey: '',
    preferAlternatives: {},
  },
};

describe('legacy state migration and backup PAT isolation', () => {
  it('migrates legacy localStorage state lacking aiPlan/syncMeta without quarantine', () => {
    const storage = createMemoryStorage({
      [STORAGE_KEY]: JSON.stringify(LEGACY_PERSISTED_STATE),
    });

    const store = createWorkoutStore(storage);
    const state = store.getState();

    expect(storage.getItem(CORRUPTED_BACKUP_KEY)).toBeNull();
    expect(state.isDemoMode).toBe(false);
    expect(state.currentCycleWeek).toBe(3);
    expect(state.f45Logs).toHaveLength(1);
    expect(state.aiPlan).toBeNull();
    expect(state.dismissedAiPlanRevisions).toEqual([]);
    expect(state.syncMeta).toEqual(DEFAULT_SYNC_META);
  });

  it('imports legacy backup JSON and keeps GitHub PAT out of exported backups', () => {
    const storage = createMemoryStorage();
    const secretToken = 'github_pat_never_export_this_token_999';
    saveGitHubSyncConfig(
      {
        owner: 'sample-user',
        repo: 'liftlog-data',
        branch: 'main',
        token: secretToken,
      },
      storage,
    );
    const deviceIdBefore = getOrCreateDeviceId(storage);

    const store = createWorkoutStore(storage);
    const importResult = store
      .getState()
      .importBackupJson(JSON.stringify(LEGACY_PERSISTED_STATE));
    expect(importResult).toEqual({ ok: true });
    expect(store.getState().currentCycleWeek).toBe(3);
    expect(store.getState().aiPlan).toBeNull();
    expect(store.getState().syncMeta).toEqual(DEFAULT_SYNC_META);

    // Exported JSON backup MUST NOT contain PAT or GitHub sync credentials
    const exported = store.getState().exportBackupJson();
    expect(exported).not.toContain(secretToken);
    expect(exported).not.toContain('liftlog-data');
    expect(exported).not.toContain('sample-user');

    // Local GitHub sync config and deviceId survive backup import untouched
    expect(loadGitHubSyncConfig(storage).token).toBe(secretToken);
    expect(getOrCreateDeviceId(storage)).toBe(deviceIdBefore);
  });
});
