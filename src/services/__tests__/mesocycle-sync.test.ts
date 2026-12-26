import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiCoachReport } from '../../domain/ai-coach';
import type { AiCycleProposal } from '../../domain/mesocycle';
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
import { prescribeSession } from '../../domain/progression-engine';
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
  token: 'github_pat_mesocycle_isolation_secret_4321',
};

const SAMPLE_PROPOSAL: AiCycleProposal = {
  proposalId: 'proposal-2026-12-26-strength',
  createdAt: '2026-12-26T08:00:00Z',
  recommendedPhase: 'strength',
  plannedWeeks: 4,
  title: '볼륨 적응이 마무리되어 4주 스트렝스 전환을 제안해요',
  rationaleMetrics: [
    '최근 4주 평균 볼륨 13세트 유지',
    '관절 통증 기록 없음',
  ],
  weeklyAdjustments: {
    repRange: '탑세트 1~5회 / 백오프 4~6회',
    rirTarget: 'RIR 1~3',
    volumeBand: '주 8~12세트',
    hiitPerWeek: '주 0~1회',
    dietAlignment: '유지 칼로리와 충분한 탄수화물',
  },
  alternatives: [
    {
      phase: 'cut_retention',
      title: '감량 근보존 4주 전환',
      whenToPick: '허리둘레와 체지방을 먼저 정리하고 싶을 때',
    },
  ],
  cautionNote: '고중량 탑세트 전 워밍업을 충분히 진행해 주세요',
};

describe('mesocycle migration, store actions, history, profile sync payload, and PAT isolation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Saturday, 2026-12-26 10:00 local time
    vi.setSystemTime(new Date(2026, 11, 26, 10, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('migrates legacy state without activeCycle/cycleHistory/dismissedCycleProposalIds while keeping schemaVersion 1', () => {
    const legacyState = {
      schemaVersion: 1,
      isDemoMode: false,
      currentCycleWeek: 3,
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
    expect(store.getState().activeCycle).toBeNull();
    expect(store.getState().cycleHistory).toEqual([]);
    expect(store.getState().dismissedCycleProposalIds).toEqual([]);

    const importRes = store
      .getState()
      .importBackupJson(JSON.stringify(legacyState));
    expect(importRes).toEqual({ ok: true });
    expect(store.getState().activeCycle).toBeNull();
    expect(store.getState().cycleHistory).toEqual([]);
  });

  it('handles startManualCycle, acceptCycleProposal (recommended & alternative), dismissCycleProposal, clearActiveCycle, and history accumulation', () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();
    store.getState().markProfileSynced();
    expect(store.getState().syncMeta.profileDirty).toBe(false);

    // 1. Start manual hypertrophy cycle on 2026-12-01
    vi.setSystemTime(new Date(2026, 11, 1, 9, 0, 0));
    const first = store
      .getState()
      .startManualCycle('hypertrophy', 5, '겨울 근비대 시작');
    expect(first?.phase).toBe('hypertrophy');
    expect(first?.startDateISO).toBe('2026-12-01');
    expect(first?.plannedWeeks).toBe(5);
    expect(first?.startedBy).toBe('manual');
    expect(store.getState().syncMeta.profileDirty).toBe(true);
    expect(store.getState().cycleHistory).toHaveLength(0);

    // 2. Accept AI proposal on 2026-12-22 (21 days elapsed -> 3 completed weeks)
    vi.setSystemTime(new Date(2026, 11, 22, 9, 0, 0));
    store.getState().markProfileSynced();
    const accepted = store.getState().acceptCycleProposal(SAMPLE_PROPOSAL);
    expect(accepted?.phase).toBe('strength');
    expect(accepted?.plannedWeeks).toBe(4);
    expect(accepted?.startDateISO).toBe('2026-12-22');
    expect(accepted?.startedBy).toBe('ai_proposal');
    expect(accepted?.proposalId).toBe(SAMPLE_PROPOSAL.proposalId);
    expect(store.getState().syncMeta.profileDirty).toBe(true);

    // Previous hypertrophy cycle archived in cycleHistory
    expect(store.getState().cycleHistory).toHaveLength(1);
    expect(store.getState().cycleHistory[0]).toMatchObject({
      phase: 'hypertrophy',
      startDateISO: '2026-12-01',
      endDateISO: '2026-12-22',
      plannedWeeks: 5,
      completedWeeks: 3,
    });

    // 3. Accept alternative phase from proposal on 2026-12-26
    vi.setSystemTime(new Date(2026, 11, 26, 9, 0, 0));
    const altAccepted = store
      .getState()
      .acceptCycleProposal(SAMPLE_PROPOSAL, 'cut_retention', 4);
    expect(altAccepted?.phase).toBe('cut_retention');
    expect(altAccepted?.reason).toBe('감량 근보존 4주 전환');
    expect(store.getState().cycleHistory).toHaveLength(2);
    expect(store.getState().cycleHistory[0]?.phase).toBe('strength');

    // 4. Dismiss proposal deduplicates and marks profileDirty
    store.getState().markProfileSynced();
    store.getState().dismissCycleProposal('prop-dismiss-1');
    store.getState().dismissCycleProposal('prop-dismiss-1');
    expect(store.getState().dismissedCycleProposalIds).toEqual([
      'prop-dismiss-1',
    ]);
    expect(store.getState().syncMeta.profileDirty).toBe(true);

    // 5. Clear active cycle archives current cycle and returns activeCycle to null
    store.getState().markProfileSynced();
    store.getState().clearActiveCycle();
    expect(store.getState().activeCycle).toBeNull();
    expect(store.getState().cycleHistory).toHaveLength(3);
    expect(store.getState().cycleHistory[0]?.phase).toBe('cut_retention');
    expect(store.getState().syncMeta.profileDirty).toBe(true);
  });

  it('includes activeCycle, recent 10 cycleHistory entries, and dismissedCycleProposalIds in state/profile payload without leaking PAT', async () => {
    const storage = createMemoryStorage();
    saveGitHubSyncConfig(SAMPLE_CONFIG, storage);
    const deviceId = getOrCreateDeviceId(storage);
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();

    // Generate 12 historical cycles so we verify slice(0, 10) cap in profile snapshot
    for (let i = 0; i < 12; i += 1) {
      store.getState().startManualCycle('hypertrophy', 4, `블록 ${i + 1}`);
    }
    store.getState().acceptCycleProposal(SAMPLE_PROPOSAL);
    store.getState().dismissCycleProposal('prop-old-ignored');

    expect(store.getState().cycleHistory.length).toBeGreaterThan(10);

    const profilePayload = buildProfileSnapshotPayload(
      store.getState(),
      deviceId,
      '2026-12-26T09:00:00.000Z',
      '2026-12-26',
    );
    const parsed = ProfileSnapshotFileSchema.safeParse(profilePayload);
    expect(parsed.success).toBe(true);

    expect(profilePayload.activeCycle?.phase).toBe('strength');
    expect(profilePayload.activeCycle?.proposalId).toBe(
      SAMPLE_PROPOSAL.proposalId,
    );
    expect(profilePayload.cycleHistory).toHaveLength(10);
    expect(profilePayload.dismissedCycleProposalIds).toEqual([
      'prop-old-ignored',
    ]);

    // PAT must never leak into profile payload or exported backup
    expect(JSON.stringify(profilePayload)).not.toContain(SAMPLE_CONFIG.token);
    expect(store.getState().exportBackupJson()).not.toContain(
      SAMPLE_CONFIG.token,
    );

    // Verify syncManager pulls ai/coach.json with cycleProposal and pushes profile snapshot
    const remoteReport: AiCoachReport = {
      schemaVersion: 1,
      revision: 'rev-coach-cycle-1',
      generatedAt: '2026-12-26T09:00:00Z',
      basedOnLogDate: '2026-12-26',
      headline: '다음 블록 전환 제안',
      sections: {
        training: '볼륨이 충분히 쌓였어요.',
        recovery: '회복 상태가 좋아요.',
        nextFocus: '스트렝스 전환을 추천해요.',
      },
      actionItems: ['탑세트 1~5회 집중'],
      handledRequestIds: [],
      replyToRequests: [],
      cycleProposal: SAMPLE_PROPOSAL,
    };

    const capturedWrites: Array<{ path: string; payload: unknown }> = [];
    const manager = createSyncManager({
      store,
      storage,
      isOnline: () => true,
      onSyncingChange: () => {},
      client: {
        testConnection: vi.fn(),
        readJsonFile: vi.fn(),
        writeJsonFile: vi
          .fn()
          .mockImplementation(async (_cfg, path, payload) => {
            capturedWrites.push({ path, payload });
            return { sha: 'sha_ok', attempts: 1 };
          }),
        readAiPlan: vi
          .fn()
          .mockResolvedValue({ status: 'not_found', plan: null }),
        readAiCoachReport: vi
          .fn()
          .mockResolvedValue({ status: 'loaded', report: remoteReport }),
      },
    });

    const syncRes = await manager.syncNow();
    expect(syncRes.ok).toBe(true);
    expect(
      store.getState().aiCoachReport?.cycleProposal?.proposalId,
    ).toBe(SAMPLE_PROPOSAL.proposalId);

    const profileWrite = capturedWrites.find((w) =>
      w.path.startsWith('state/profile.'),
    );
    expect(profileWrite).toBeDefined();
    expect(JSON.stringify(profileWrite!.payload)).not.toContain(
      SAMPLE_CONFIG.token,
    );
  });

  it('records accurate deload cycleWeek on activeSession (H1), preserves proposalId in history (H3), guards CNS trim on deload (M3), and aligns daily sync isDeloadWeek (M5)', () => {
    const storage = createMemoryStorage();
    const deviceId = getOrCreateDeviceId(storage);
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();

    // H1 Case 1: legacy currentCycleWeek === 6 + activeCycle hypertrophy (non-deload) -> activeSession.cycleWeek !== 6
    store.getState().setCycleWeek(6);
    store.getState().startManualCycle('hypertrophy', 5);
    store.getState().startWorkout('tue', { dateISO: '2026-12-22' });
    expect(store.getState().activeSession?.cycleWeek).toBe(1);

    // M5: daily sync payload reports isDeloadWeek: false during hypertrophy overload even when legacy week is 6
    const overloadDaily = buildDailySyncLogPayload(
      store.getState(),
      '2026-12-22',
      deviceId,
      '2026-12-22T10:00:00Z',
    );
    expect(DailySyncLogFileSchema.safeParse(overloadDaily).success).toBe(true);
    expect(overloadDaily.conditionSummary.isDeloadWeek).toBe(false);
    store.getState().discardActiveWorkout();

    // H1 Case 2 + M3: currentCycleWeek === 1 + resensitization_recovery (-10% deload)
    store.getState().setCycleWeek(1);
    store.getState().startManualCycle('resensitization_recovery', 2);
    store.getState().togglePendingCnsTrim('tue');

    // Start workout with CNS trim requested -> M3 guards CNS trim on deload week!
    store.getState().startWorkout('tue', {
      dateISO: '2026-12-23',
      applyCnsTrim: true,
    });
    const recoverySession = store.getState().activeSession!;
    expect(recoverySession.cycleWeek).toBe(6);
    expect(recoverySession.cnsTrimApplied).toBe(false);
    // bench_top is 80kg (-10% from 90kg); complete top set and finish session
    expect(recoverySession.exercises[0]?.sets[0]?.weightKg).toBe(80);
    store.getState().tapCompleteCurrentSet();
    store.getState().confirmCurrentSetRir(3);
    store.getState().finishWorkout();

    // Saved WeightSessionLog has cycleWeek: 6 so next non-deload block ignores the -10% deload weight
    const savedRecoveryLog = store.getState().weightLogs[0]!;
    expect(savedRecoveryLog.cycleWeek).toBe(6);

    // M5: daily sync payload reports isDeloadWeek: true during recovery cycle even when currentCycleWeek is 1
    const recoveryDaily = buildDailySyncLogPayload(
      store.getState(),
      '2026-12-23',
      deviceId,
      '2026-12-23T10:00:00Z',
    );
    expect(recoveryDaily.conditionSummary.isDeloadWeek).toBe(true);

    // Seed a prior normal session (90kg) before the deload -> next non-deload prescription must NOT drop to 80kg
    const nextPrescribed = prescribeSession({
      dayKey: 'tue',
      cycleWeek: 1,
      weightLogs: [
        {
          id: 'log_prior_normal',
          dateISO: '2026-12-16',
          dayKey: 'tue',
          cycleWeek: 2,
          title: '상체 A',
          exercises: [
            {
              exerciseId: 'bench_top',
              exerciseName: '벤치프레스 (탑세트)',
              role: 'top',
              liftKey: 'bench',
              usedAlternative: false,
              sets: [
                {
                  setNumber: 1,
                  weightKg: 90,
                  actualReps: 4,
                  rir: 2,
                  completed: true,
                },
              ],
            },
          ],
        },
        savedRecoveryLog,
      ],
      baseOneRm: DEFAULT_USER_PROFILE.baseOneRm,
    });
    expect(
      nextPrescribed.exercises.find((e) => e.definition.id === 'bench_top')
        ?.prescribedWeightKg,
    ).toBe(90);

    // H3: accepting proposal then clearing preserves proposalId in cycleHistory
    store.getState().acceptCycleProposal(SAMPLE_PROPOSAL);
    store.getState().clearActiveCycle();
    expect(store.getState().cycleHistory[0]?.proposalId).toBe(
      SAMPLE_PROPOSAL.proposalId,
    );
  });
});
