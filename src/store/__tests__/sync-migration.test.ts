import { describe, expect, it } from 'vitest';
import { DEFAULT_SYNC_META } from '../../domain/ai-plan';
import { DEFAULT_USER_PROFILE } from '../../domain/routine-model-a';
import {
  cleanupLegacyGitHubSyncStorage,
  getOrCreateDeviceId,
  loadRelaySyncConfig,
  saveRelaySyncConfig,
} from '../../services/relay-sync-storage';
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
    geminiApiKey: 'AIzaLegacyKeyShouldBeIgnored123',
    preferAlternatives: {},
  },
};

describe('legacy state migration, GitHub PAT cleanup, and Relay token backup isolation', () => {
  it('migrates legacy localStorage state cleanly with v3 memory/summary defaults and cleans up legacy GitHub PAT keys', () => {
    const storage = createMemoryStorage({
      [STORAGE_KEY]: JSON.stringify(LEGACY_PERSISTED_STATE),
      liftlog_github_sync_config_v1: JSON.stringify({
        owner: 'legacy-owner',
        repo: 'liftlog-data',
        branch: 'main',
        token: 'github_pat_legacy_to_remove_123456',
      }),
      'liftlog-github-sync-config-legacy': 'old-value',
    });

    cleanupLegacyGitHubSyncStorage(storage);
    expect(storage.getItem('liftlog_github_sync_config_v1')).toBeNull();
    expect(storage.getItem('liftlog-github-sync-config-legacy')).toBeNull();

    const store = createWorkoutStore(storage);
    const state = store.getState();

    expect(storage.getItem(CORRUPTED_BACKUP_KEY)).toBeNull();
    expect(state.isDemoMode).toBe(false);
    expect(state.currentCycleWeek).toBe(3);
    expect(state.f45Logs).toHaveLength(1);
    expect(state.aiPlan).toBeNull();
    expect(state.aiCoachReport).toBeNull();
    expect(state.coachRequests).toEqual([]);
    expect(state.coachMemories).toEqual([]);
    expect(state.chatSessionSummary).toBeNull();
    expect(state.dismissedAiPlanRevisions).toEqual([]);
    expect(state.syncMeta).toEqual(DEFAULT_SYNC_META);
    expect(state.settings).toEqual({
      soundEnabled: true,
      vibrationEnabled: false,
      preferAlternatives: {},
    });
    expect('geminiApiKey' in state.settings).toBe(false);
  });

  it('imports legacy backup JSON containing geminiApiKey and keeps Relay deviceToken out of exported backups', () => {
    const storage = createMemoryStorage();
    const relayToken = 'relay_dev_tok_never_export_999';
    saveRelaySyncConfig(
      {
        relayUrl: 'https://relay.example.workers.dev',
        deviceId: 'dev_test_001',
        deviceToken: relayToken,
        deviceName: '테스트 기기',
        pairedAt: '2026-12-28T00:00:00.000Z',
        enabled: true,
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
    expect(store.getState().coachMemories).toEqual([]);
    expect(store.getState().chatSessionSummary).toBeNull();

    // Exported JSON backup MUST NOT contain Relay deviceToken or legacy geminiApiKey
    const exported = store.getState().exportBackupJson();
    expect(exported).not.toContain(relayToken);
    expect(exported).not.toContain('AIzaLegacyKeyShouldBeIgnored123');
    expect(exported).not.toContain('geminiApiKey');

    // Local Relay config and deviceId survive backup import untouched
    expect(loadRelaySyncConfig(storage).deviceToken).toBe(relayToken);
    expect(getOrCreateDeviceId(storage)).toBe(deviceIdBefore);
  });
});
