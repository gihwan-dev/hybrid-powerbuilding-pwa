import type {
  A2UISurface,
  ChatMessage,
  DailyMealTimeline,
  DailyWorkoutPlan,
  DietProfile,
  DynamicFormSchemaDef,
  DynamicRecord,
} from '@liftlog/sync-protocol';
import { describe, expect, it } from 'vitest';
import { PersistedAppStateSchema } from '../schemas';
import { createWorkoutStore, STORAGE_KEY } from '../workout-store';

const NOW_ISO = '2026-12-28T09:00:00.000Z';

function createMemoryStorage(initial?: Record<string, string>): Storage {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

function makeSurface(revision: number): A2UISurface {
  return {
    surfaceId: 'today_top',
    revision,
    title: `오늘 브리핑 v${revision}`,
    createdBy: 'ai',
    updatedAt: NOW_ISO,
    nodes: [
      {
        id: `note_v${revision}`,
        type: 'NoteText',
        props: { text: `리비전 ${revision} 안내` },
      },
    ],
  };
}

describe('v3 store migration and actions', () => {
  it('migrates legacy v2 localStorage and JSON backup data losslessly with v3 defaults', () => {
    const legacyV2State = {
      schemaVersion: 1,
      isDemoMode: false,
      currentCycleWeek: 3,
      selectedDayOverride: null,
      pendingCnsTrimForDay: null,
      userProfile: {
        heightCm: 178,
        weightKg: 76.5,
        bodyFatPct: 14.2,
        baseOneRm: { bench: 110, squat: 150, deadlift: 185, ohp: 70 },
      },
      weightLogs: [],
      f45Logs: [],
      recoveryLogs: [],
      activeSession: null,
      lastCompletedSummary: null,
      settings: {
        soundEnabled: true,
        vibrationEnabled: false,
        preferAlternatives: {},
      },
      programId: 'classic_hybrid',
      ptLogs: [],
      dietLogs: [],
    };

    const storage = createMemoryStorage({
      [STORAGE_KEY]: JSON.stringify(legacyV2State),
    });

    const store = createWorkoutStore(storage);
    const state = store.getState();

    expect(state.isDemoMode).toBe(false);
    expect(state.currentCycleWeek).toBe(3);
    expect(state.userProfile.weightKg).toBe(76.5);
    expect(state.chatMessages).toEqual([]);
    expect(state.dailyWorkoutPlans).toEqual({});
    expect(state.dailyMealTimelines).toEqual({});
    expect(state.dietProfile).toBeNull();
    expect(state.a2uiSurfaces).toEqual({});
    expect(state.a2uiSurfaceHistory).toEqual({});
    expect(state.hiddenA2uiSurfaceIds).toEqual([]);
    expect(state.dynamicFormSchemas).toEqual({});
    expect(state.dynamicRecords).toEqual([]);

    // Also test importBackupJson with a v2-only backup string
    const importRes = store.getState().importBackupJson(
      JSON.stringify({
        ...legacyV2State,
        currentCycleWeek: 5,
      }),
    );
    expect(importRes).toEqual({ ok: true });
    expect(store.getState().currentCycleWeek).toBe(5);
    expect(store.getState().a2uiSurfaces).toEqual({});
  });

  it('retains up to 5 previous A2UI surfaces in history and supports revert and hide toggles', () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);

    for (let rev = 1; rev <= 7; rev += 1) {
      const saved = store.getState().upsertA2uiSurface(makeSurface(rev));
      expect(saved?.revision).toBe(rev);
    }

    expect(store.getState().a2uiSurfaces.today_top?.revision).toBe(7);
    const historyRevs = (store.getState().a2uiSurfaceHistory.today_top ?? []).map(
      (s) => s.revision,
    );
    expect(historyRevs).toEqual([6, 5, 4, 3, 2]);
    expect(historyRevs).toHaveLength(5);

    const reverted1 = store.getState().revertA2uiSurface('today_top');
    expect(reverted1?.revision).toBe(6);
    expect(store.getState().a2uiSurfaces.today_top?.revision).toBe(6);
    expect(
      (store.getState().a2uiSurfaceHistory.today_top ?? []).map((s) => s.revision),
    ).toEqual([5, 4, 3, 2]);

    store.getState().toggleHideA2uiSurface('today_top');
    expect(store.getState().hiddenA2uiSurfaceIds).toContain('today_top');
    store.getState().toggleHideA2uiSurface('today_top');
    expect(store.getState().hiddenA2uiSurfaceIds).not.toContain('today_top');
  });

  it('persists v3 entities, validates dynamic records against schemas, and roundtrips JSON backup without secrets', () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);

    const schema: DynamicFormSchemaDef = {
      schemaId: 'shoulder_pain_v1',
      version: 1,
      title: '어깨 통증 기록',
      targetSurfaceId: 'checkin_form',
      createdBy: 'ai',
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      fields: [
        {
          key: 'shoulderPainNrs',
          label: '어깨 통증 NRS',
          type: 'nrs_0_10',
          required: true,
          safetyTag: 'joint_pain',
          bodyRegion: 'shoulder',
        },
      ],
    };

    expect(store.getState().upsertDynamicFormSchema(schema)?.schemaId).toBe(
      'shoulder_pain_v1',
    );

    // Invalid dynamic record (missing required field) is rejected
    const badRecord: DynamicRecord = {
      schemaId: 'shoulder_pain_v1',
      schemaVersion: 1,
      dateISO: '2026-12-28',
      recordedAt: NOW_ISO,
      values: {},
    };
    expect(store.getState().saveDynamicRecord(badRecord)).toBeNull();

    // Valid record is persisted
    const goodRecord = store.getState().saveDynamicRecord({
      schemaId: 'shoulder_pain_v1',
      schemaVersion: 1,
      dateISO: '2026-12-28',
      recordedAt: NOW_ISO,
      values: { shoulderPainNrs: 3 },
    });
    expect(goodRecord).not.toBeNull();
    expect(store.getState().dynamicRecords).toHaveLength(1);

    const workoutPlan: DailyWorkoutPlan = {
      dateISO: '2026-12-28',
      revision: 1,
      title: '하체 스트렝스',
      focusSummary: '스쿼트 중심 볼륨 조절',
      estimatedMinutes: 60,
      safetyBadges: [],
      generatedBy: 'ai',
      generatedAt: NOW_ISO,
      reason: '수면이 좋아 메인 리프트 유지',
      exercises: [],
    };
    expect(store.getState().upsertDailyWorkoutPlan(workoutPlan)?.title).toBe(
      '하체 스트렝스',
    );

    const mealTimeline: DailyMealTimeline = {
      dateISO: '2026-12-28',
      revision: 1,
      targetCalories: 2500,
      targetCarbsG: 300,
      targetProteinG: 180,
      targetFatG: 65,
      slots: [],
      updatedAt: NOW_ISO,
    };
    expect(
      store.getState().upsertDailyMealTimeline(mealTimeline)?.targetCalories,
    ).toBe(2500);

    const dietProfile: DietProfile = {
      goalSummary: '체지방 유지 근비대',
      dailyCalories: 2500,
      carbsG: 300,
      proteinG: 180,
      fatG: 65,
      preferredFoods: ['닭가슴살'],
      avoidedFoods: [],
      mealTimes: ['08:00', '13:00', '19:00'],
      updatedAt: NOW_ISO,
    };
    expect(store.getState().setDietProfile(dietProfile)?.dailyCalories).toBe(
      2500,
    );

    const chatMsg: ChatMessage = {
      messageId: 'chat-1',
      role: 'user',
      text: '어깨가 조금 뻐근해',
      createdAt: NOW_ISO,
      status: 'completed',
    };
    expect(store.getState().appendChatMessage(chatMsg)?.messageId).toBe('chat-1');

    // Export and import into a fresh store
    const exported = store.getState().exportBackupJson();
    const freshStore = createWorkoutStore(createMemoryStorage());
    expect(freshStore.getState().importBackupJson(exported)).toEqual({ ok: true });
    expect(freshStore.getState().dynamicRecords).toHaveLength(1);
    expect(freshStore.getState().dailyWorkoutPlans['2026-12-28']?.title).toBe(
      '하체 스트렝스',
    );
    expect(freshStore.getState().dietProfile?.dailyCalories).toBe(2500);
    expect(freshStore.getState().chatMessages).toHaveLength(1);

    // Backup containing secret material must be rejected
    const secretBackup = JSON.stringify({
      ...JSON.parse(exported),
      chatMessages: [
        {
          messageId: 'secret-msg',
          role: 'user',
          text: 'github_pat_11ABCDEF0123456789_secretValue999',
          createdAt: NOW_ISO,
        },
      ],
    });
    const secretRes = freshStore.getState().importBackupJson(secretBackup);
    expect(secretRes.ok).toBe(false);
  });

  it('deep-clones A2UI surfaces on upsert/revert, validates record keys and internal IDs, and rejects top-level secrets in backups (M-3)', () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);

    const inputV1 = makeSurface(1);
    const returnedV1 = store.getState().upsertA2uiSurface(inputV1);
    expect(returnedV1).not.toBeNull();

    // Mutating caller input or returned object must not mutate stored state
    inputV1.title = '외부 변이 1';
    if (inputV1.nodes[0]?.props) {
      inputV1.nodes[0].props.text = '변조됨';
    }
    if (returnedV1) {
      returnedV1.title = '외부 변이 2';
    }
    expect(store.getState().a2uiSurfaces.today_top?.title).toBe('오늘 브리핑 v1');
    expect(store.getState().a2uiSurfaces.today_top?.nodes[0]?.props?.text).toBe(
      '리비전 1 안내',
    );

    store.getState().upsertA2uiSurface(makeSurface(2));
    const reverted = store.getState().revertA2uiSurface('today_top');
    expect(reverted?.revision).toBe(1);
    if (reverted) {
      reverted.title = '복원 반환 변이';
    }
    expect(store.getState().a2uiSurfaces.today_top?.title).toBe('오늘 브리핑 v1');

    // Schema rejects invalid/mismatched keys in a2uiSurfaces, a2uiSurfaceHistory, dynamicFormSchemas
    const exportedObj = JSON.parse(store.getState().exportBackupJson()) as Record<
      string,
      unknown
    >;

    expect(
      PersistedAppStateSchema.safeParse({
        ...exportedObj,
        a2uiSurfaces: {
          checkin_form: makeSurface(1), // mismatched surfaceId 'today_top'
        },
      }).success,
    ).toBe(false);

    expect(
      PersistedAppStateSchema.safeParse({
        ...exportedObj,
        dynamicFormSchemas: {
          invalid_key: {
            schemaId: 'other_id',
            version: 1,
            title: '불일치',
            targetSurfaceId: 'checkin_form',
            createdBy: 'ai',
            createdAt: NOW_ISO,
            updatedAt: NOW_ISO,
            fields: [{ key: 'weight', label: '체중', type: 'number' }],
          },
        },
      }).success,
    ).toBe(false);

    // Top-level secret keys and prototype pollution must be rejected BEFORE schema stripping
    for (const badField of [
      { pat: 'top_level_pat_value' },
      { deviceToken: 'tok_0123456789abcdef' },
      { bootstrapSecret: 'super_secret_bootstrap' },
    ]) {
      const res = store
        .getState()
        .importBackupJson(JSON.stringify({ ...exportedObj, ...badField }));
      expect(res.ok).toBe(false);
    }

    const pollutedRaw = `{"__proto__":{"polluted":true},${JSON.stringify(exportedObj).slice(1)}`;
    expect(store.getState().importBackupJson(pollutedRaw).ok).toBe(false);
  });
});
