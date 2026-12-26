import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TRAINING_GOAL_PROFILE } from '../../domain/body-metrics';
import { DEFAULT_USER_PROFILE } from '../../domain/routine-model-a';
import {
  getOrCreateDeviceId,
  saveGitHubSyncConfig,
  type GitHubSyncConfig,
} from '../github-sync-storage';
import { createSyncManager } from '../sync-manager';
import {
  DailySyncLogFileSchema,
  ProfileSnapshotFileSchema,
  buildDailySyncLogPayload,
  buildProfileSnapshotPayload,
} from '../sync-payloads';
import {
  CORRUPTED_BACKUP_KEY,
  STORAGE_KEY,
  createWorkoutStore,
} from '../../store/workout-store';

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

const SAMPLE_CONFIG: GitHubSyncConfig = {
  owner: 'sample-user',
  repo: 'liftlog-data',
  branch: 'main',
  token: 'github_pat_body_metrics_isolation_secret_9876',
};

describe('body check-in migration, store syncing, payloads, and PAT isolation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Saturday, 2026-12-26 10:00 local time
    vi.setSystemTime(new Date(2026, 11, 26, 10, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('migrates legacy state lacking trainingGoal and bodyCheckInLogs with schemaVersion 1', () => {
    const legacyState = {
      schemaVersion: 1,
      isDemoMode: false,
      currentCycleWeek: 2,
      selectedDayOverride: null,
      pendingCnsTrimForDay: null,
      userProfile: DEFAULT_USER_PROFILE,
      weightLogs: [],
      f45Logs: [],
      recoveryLogs: [],
      activeSession: null,
      lastCompletedSummary: null,
      settings: {
        soundEnabled: true,
        vibrationEnabled: true,
        preferAlternatives: {},
      },
    };

    const storage = createMemoryStorage({
      [STORAGE_KEY]: JSON.stringify(legacyState),
    });

    const store = createWorkoutStore(storage);
    expect(storage.getItem(CORRUPTED_BACKUP_KEY)).toBeNull();
    expect(store.getState().schemaVersion).toBe(1);
    expect(store.getState().trainingGoal).toEqual(DEFAULT_TRAINING_GOAL_PROFILE);
    expect(store.getState().bodyCheckInLogs).toEqual({});

    const importResult = store
      .getState()
      .importBackupJson(JSON.stringify(legacyState));
    expect(importResult).toEqual({ ok: true });
    expect(store.getState().trainingGoal).toEqual(DEFAULT_TRAINING_GOAL_PROFILE);
    expect(store.getState().bodyCheckInLogs).toEqual({});
  });

  it('syncs latest weight/bodyFat to userProfile without mutating baseOneRm, preserves order on backfill, and caps focusMuscles to 2', () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();

    const originalOneRm = { ...store.getState().userProfile.baseOneRm };
    const originalHeight = store.getState().userProfile.heightCm;

    // Save today check-in (2026-12-26)
    store.getState().saveBodyCheckIn({
      dateISO: '2026-12-26',
      bodyCheckIn: {
        weightKg: 66.4,
        waistCm: 79.5,
        bodyFatPct: 14.5,
        restingHrBpm: 58,
        measuredFasted: true,
      },
      readiness: {
        sleepHours: 7.5,
        energyScore: 4,
        sorenessScore: 2,
      },
      jointPain: [{ area: 'knee', score: 3, note: '스쿼트 하단 약간 뻐근' }],
      functionalCheck: {
        sidePlankLeftSec: 65,
        sidePlankRightSec: 60,
        deepSquatPass: true,
        straightLegRaisePass: true,
      },
    });

    expect(store.getState().userProfile.weightKg).toBe(66.4);
    expect(store.getState().userProfile.bodyFatPct).toBe(14.5);
    expect(store.getState().userProfile.baseOneRm).toEqual(originalOneRm);
    expect(store.getState().userProfile.heightCm).toBe(originalHeight);
    expect(store.getState().syncMeta.pendingLogDates).toContain('2026-12-26');
    expect(store.getState().syncMeta.profileDirty).toBe(true);

    // Backfill an older check-in (2026-12-20) -> must NOT overwrite newer userProfile weight
    store.getState().saveBodyCheckIn({
      dateISO: '2026-12-20',
      bodyCheckIn: { weightKg: 65.1 },
    });
    expect(store.getState().userProfile.weightKg).toBe(66.4);

    // H2: Partial update on same date preserves existing bodyCheckIn, readiness, jointPain, functionalCheck
    store.getState().saveBodyCheckIn({
      dateISO: '2026-12-26',
      jointPain: [{ area: 'shoulder', score: 2 }],
    });
    const mergedLog = store.getState().bodyCheckInLogs['2026-12-26'];
    expect(mergedLog?.bodyCheckIn?.weightKg).toBe(66.4);
    expect(mergedLog?.bodyCheckIn?.waistCm).toBe(79.5);
    expect(mergedLog?.readiness?.sleepHours).toBe(7.5);
    expect(mergedLog?.functionalCheck?.deepSquatPass).toBe(true);
    expect(mergedLog?.jointPain.map((p) => p.area).sort()).toEqual([
      'knee',
      'shoulder',
    ]);

    // H2: Deleting weight on today with replace: true reverts userProfile.weightKg to previous latest check-in (2026-12-20 -> 65.1)
    store.getState().saveBodyCheckIn({
      dateISO: '2026-12-26',
      replace: true,
      jointPain: [{ area: 'knee', score: 4 }],
    });
    expect(store.getState().bodyCheckInLogs['2026-12-26']?.bodyCheckIn).toBeUndefined();
    expect(store.getState().userProfile.weightKg).toBe(65.1);

    // H2: Past backfill on clean state does NOT overwrite initial userProfile weight
    const freshStore = createWorkoutStore(createMemoryStorage());
    freshStore.getState().resetToLiveCleanState();
    freshStore.getState().updateUserProfile({ weightKg: 68.0, bodyFatPct: 16.0 });
    freshStore.getState().saveBodyCheckIn({
      dateISO: '2026-12-20',
      bodyCheckIn: { weightKg: 64.0, bodyFatPct: 14.0 },
    });
    expect(freshStore.getState().userProfile.weightKg).toBe(68.0);
    expect(freshStore.getState().userProfile.bodyFatPct).toBe(16.0);

    // H3: Store sanitizers enforce unified BODY_CHECKIN_LIMITS
    freshStore.getState().saveBodyCheckIn({
      dateISO: '2026-12-26',
      replace: true,
      bodyCheckIn: {
        weightKg: 15, // below 20
        waistCm: 250, // above 200
        bodyFatPct: 2, // below 3
        skeletalMuscleKg: 5, // below 10
        restingHrBpm: 220, // above 180
      },
      functionalCheck: {
        sidePlankLeftSec: 900, // above 600
      },
    });
    expect(freshStore.getState().bodyCheckInLogs['2026-12-26']?.bodyCheckIn).toBeUndefined();
    expect(freshStore.getState().bodyCheckInLogs['2026-12-26']?.functionalCheck).toBeUndefined();

    // Update trainingGoal -> caps focusMuscles at 2 and marks profileDirty
    store.getState().markProfileSynced();
    expect(store.getState().syncMeta.profileDirty).toBe(false);

    store.getState().updateTrainingGoal({
      primary: 'strength',
      focusMuscles: ['quads', 'posterior_chain', 'chest'],
      sexForBenchmarks: 'female',
      preferredBlockWeeks: 5,
    });

    expect(store.getState().trainingGoal).toEqual({
      primary: 'strength',
      focusMuscles: ['quads', 'posterior_chain'],
      sexForBenchmarks: 'female',
      preferredBlockWeeks: 5,
    });
    expect(store.getState().syncMeta.profileDirty).toBe(true);
  });

  it('emits valid logs/ and state/profile payloads with bodyCheckIn and trainingGoal and never leaks PAT', async () => {
    const storage = createMemoryStorage();
    saveGitHubSyncConfig(SAMPLE_CONFIG, storage);
    const deviceId = getOrCreateDeviceId(storage);
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();

    store.getState().updateTrainingGoal({
      primary: 'fat_loss',
      focusMuscles: ['back'],
      sexForBenchmarks: 'male',
      preferredBlockWeeks: 6,
    });
    store.getState().saveBodyCheckIn({
      dateISO: '2026-12-26',
      bodyCheckIn: {
        weightKg: 65,
        waistCm: 80,
        bodyFatPct: 15,
        restingHrBpm: 56,
        measuredFasted: true,
      },
      readiness: {
        sleepHours: 8,
        energyScore: 5,
        sorenessScore: 1,
      },
      jointPain: [{ area: 'shoulder', score: 2 }],
      functionalCheck: {
        sidePlankLeftSec: 70,
        sidePlankRightSec: 68,
        conditioningScore: 50,
        conditioningLabel: '에어바이크 칼로리',
        deepSquatPass: true,
        straightLegRaisePass: true,
      },
    });

    const dailyPayload = buildDailySyncLogPayload(
      store.getState(),
      '2026-12-26',
      deviceId,
      '2026-12-26T09:00:00.000Z',
    );
    const profilePayload = buildProfileSnapshotPayload(
      store.getState(),
      deviceId,
      '2026-12-26T09:00:00.000Z',
    );
    const exportedBackup = store.getState().exportBackupJson();

    expect(DailySyncLogFileSchema.safeParse(dailyPayload).success).toBe(true);
    expect(ProfileSnapshotFileSchema.safeParse(profilePayload).success).toBe(
      true,
    );

    expect(dailyPayload.bodyCheckIn?.weightKg).toBe(65);
    expect(dailyPayload.bodyCheckIn?.waistCm).toBe(80);
    expect(dailyPayload.readiness?.sleepHours).toBe(8);
    expect(dailyPayload.jointPain).toEqual([{ area: 'shoulder', score: 2 }]);
    expect(dailyPayload.functionalCheck?.deepSquatPass).toBe(true);

    expect(profilePayload.trainingGoal).toEqual({
      primary: 'fat_loss',
      focusMuscles: ['back'],
      sexForBenchmarks: 'male',
      preferredBlockWeeks: 6,
    });
    expect(profilePayload.latestBodyMetricsSummary.ffmi).toBe(20.54);
    expect(profilePayload.latestBodyMetricsSummary.normalizedFfmi).toBe(21.52);
    expect(profilePayload.latestBodyMetricsSummary.whtrStatus).toBe('optimal');
    expect(profilePayload.latestBodyMetricsSummary.jointPain14d.maxScore).toBe(2);

    // Date without check-in omits optional check-in fields cleanly
    const emptyDayPayload = buildDailySyncLogPayload(
      store.getState(),
      '2026-12-25',
      deviceId,
      '2026-12-26T09:00:00.000Z',
    );
    expect(DailySyncLogFileSchema.safeParse(emptyDayPayload).success).toBe(true);
    expect(emptyDayPayload.bodyCheckIn).toBeUndefined();
    expect(emptyDayPayload.jointPain).toBeUndefined();

    // PAT isolation across logs, profile, and JSON backup
    expect(JSON.stringify(dailyPayload)).not.toContain(SAMPLE_CONFIG.token);
    expect(JSON.stringify(profilePayload)).not.toContain(SAMPLE_CONFIG.token);
    expect(exportedBackup).not.toContain(SAMPLE_CONFIG.token);

    // Sync manager pushes both daily log and profile snapshot for a body check-in date
    const writeJsonFile = vi
      .fn()
      .mockResolvedValue({ sha: 'sha_ok', attempts: 1 });
    const manager = createSyncManager({
      store,
      storage,
      isOnline: () => true,
      onSyncingChange: () => {},
      client: {
        testConnection: vi.fn(),
        readJsonFile: vi.fn(),
        writeJsonFile,
        readAiPlan: vi.fn().mockResolvedValue({ status: 'not_found', plan: null }),
        readAiCoachReport: vi
          .fn()
          .mockResolvedValue({ status: 'not_found', report: null }),
      },
    });

    const pushResult = await manager.pushPendingChanges();
    expect(pushResult.ok).toBe(true);
    expect(pushResult.pushedDates).toEqual(['2026-12-26']);
    expect(pushResult.pushedProfile).toBe(true);
    expect(store.getState().syncMeta.pendingLogDates).toEqual([]);
    expect(store.getState().syncMeta.profileDirty).toBe(false);
  });

  it('includes KST 07:30 morning check-in in latestBodyMetricsSummary when UTC date is still the previous day (H1)', async () => {
    const storage = createMemoryStorage();
    saveGitHubSyncConfig(SAMPLE_CONFIG, storage);
    const deviceId = getOrCreateDeviceId(storage);
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();

    // 2026-12-25T22:30:00.000Z is 2026-12-26 07:30 KST (UTC date = 2026-12-25, local KST date = 2026-12-26)
    const utcMorningIso = '2026-12-25T22:30:00.000Z';
    const localMorningDateISO = '2026-12-26';

    store.getState().saveBodyCheckIn({
      dateISO: localMorningDateISO,
      bodyCheckIn: {
        weightKg: 64.8,
        waistCm: 79.0,
        measuredFasted: true,
      },
      jointPain: [{ area: 'knee', score: 3 }],
    });

    const profilePayload = buildProfileSnapshotPayload(
      store.getState(),
      deviceId,
      utcMorningIso,
      localMorningDateISO,
    );

    expect(ProfileSnapshotFileSchema.safeParse(profilePayload).success).toBe(true);
    expect(profilePayload.latestBodyMetricsSummary.asOfDateISO).toBe('2026-12-26');
    expect(profilePayload.latestBodyMetricsSummary.latestWeightKg).toBe(64.8);
    expect(profilePayload.latestBodyMetricsSummary.waistCm).toBe(79);
    expect(profilePayload.latestBodyMetricsSummary.jointPain14d.maxScore).toBe(3);

    // Verify syncManager passes local todayISO into buildProfileSnapshotPayload
    const capturedPayloads: Array<{ path: string; payload: unknown }> = [];
    const manager = createSyncManager({
      store,
      storage,
      nowMs: () => Date.UTC(2026, 11, 25, 22, 30, 0),
      isOnline: () => true,
      onSyncingChange: () => {},
      client: {
        testConnection: vi.fn(),
        readJsonFile: vi.fn(),
        writeJsonFile: vi.fn().mockImplementation(async (_cfg, path, payload) => {
          capturedPayloads.push({ path, payload });
          return { sha: 'sha_ok', attempts: 1 };
        }),
        readAiPlan: vi.fn().mockResolvedValue({ status: 'not_found', plan: null }),
        readAiCoachReport: vi
          .fn()
          .mockResolvedValue({ status: 'not_found', report: null }),
      },
    });

    const pushResult = await manager.pushPendingChanges();
    expect(pushResult.ok).toBe(true);
    const profileWrite = capturedPayloads.find((item) =>
      item.path.startsWith('state/profile.'),
    );
    expect(profileWrite).toBeDefined();
    const parsedProfile = ProfileSnapshotFileSchema.parse(profileWrite!.payload);
    // In KST (UTC+9), Date.UTC(2026, 11, 25, 22, 30, 0) has local date 2026-12-26;
    // verify asOfDateISO matches local date of that instant regardless of host TZ.
    const expectedLocalDate = (() => {
      const d = new Date(Date.UTC(2026, 11, 25, 22, 30, 0));
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    })();
    expect(parsedProfile.latestBodyMetricsSummary.asOfDateISO).toBe(
      expectedLocalDate,
    );
  });
});
