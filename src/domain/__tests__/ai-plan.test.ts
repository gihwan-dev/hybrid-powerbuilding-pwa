import { describe, expect, it } from 'vitest';
import {
  AiCoachReportSchema,
  CoachRequestSchema,
} from '../ai-coach';
import {
  AiPlanSchema,
  applyAiSessionOverride,
  findMatchingAiSessionOverride,
  isSessionLockedForAiOverride,
  type AiPlan,
} from '../ai-plan';
import { prescribeSession } from '../progression-engine';
import { DEFAULT_USER_PROFILE } from '../routine-model-a';
import { createWorkoutStore } from '../../store/workout-store';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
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

const SAMPLE_AI_PLAN: AiPlan = {
  schemaVersion: 1,
  revision: '2026-12-26T00:00:00Z',
  generatedAt: '2026-12-26T00:00:00Z',
  basedOnLogDate: '2026-12-25',
  summary: '하체 피로 누적으로 스쿼트 중량과 백오프 볼륨을 낮췄어요',
  coachingNote: '수면이 회복되면 다음 주 원래 증량 트랙으로 복귀해요',
  sessionOverrides: [
    {
      dayKey: 'fri',
      reason: '금요일 일반 하체 조정',
      exerciseOverrides: [
        {
          exerciseId: 'squat_top',
          weightKg: 115,
          reason: '요일 기준 조정',
        },
      ],
    },
    {
      targetDateISO: '2026-12-25',
      templateId: 'lower_a',
      deload: false,
      intensityNote: 'RIR 2 이상 여유를 남기고 진행해요',
      reason: '전날 높은 하체 피로를 반영해 탑세트 중량과 보조 종목을 조절했어요',
      exerciseOverrides: [
        {
          exerciseId: 'squat_top',
          weightKg: 118, // rounds to 120kg for barbell
          repsMin: 3,
          repsMax: 4,
          rpe: 7.5, // RIR 2.5
          reason: '피로 누적으로 탑세트 강도를 한 단계 낮췄어요',
        },
        {
          exerciseId: 'squat_backoff',
          weightDeltaKg: -10,
          sets: 2,
          deload: true,
          reason: '백오프 세트를 2세트로 줄였어요',
        },
        {
          exerciseId: 'bulgarian_split_squat',
          useAlternative: true,
          reason: '무릎 안정성을 위해 머신 레그프레스로 대체해요',
        },
      ],
    },
  ],
};

describe('AI plan parsing, override application, and conflict protection', () => {
  it('validates AiPlanSchema and rejects sessionOverride without any target matcher', () => {
    expect(AiPlanSchema.safeParse(SAMPLE_AI_PLAN).success).toBe(true);

    const invalid = {
      ...SAMPLE_AI_PLAN,
      sessionOverrides: [
        {
          reason: '대상이 빠진 잘못된 오버라이드',
          exerciseOverrides: [],
        },
      ],
    };
    expect(AiPlanSchema.safeParse(invalid).success).toBe(false);
  });

  it('prioritizes targetDateISO match over generic dayKey match', () => {
    const matched = findMatchingAiSessionOverride(SAMPLE_AI_PLAN, {
      dateISO: '2026-12-25',
      dayKey: 'fri',
      templateId: 'lower_a',
    });

    expect(matched?.targetDateISO).toBe('2026-12-25');
    expect(matched?.reason).toContain('전날 높은 하체 피로');
  });

  it('applies weight, reps, RPE-to-RIR, deload sets, and alternative swap onto PrescribedSession', () => {
    const base = prescribeSession({
      dayKey: 'fri',
      cycleWeek: 2,
      weightLogs: [],
      baseOneRm: DEFAULT_USER_PROFILE.baseOneRm,
    });
    const override = findMatchingAiSessionOverride(SAMPLE_AI_PLAN, {
      dateISO: '2026-12-25',
      dayKey: 'fri',
      templateId: 'lower_a',
    });
    expect(override).not.toBeNull();

    const applied = applyAiSessionOverride(base, override!);
    expect(applied.applied).toBe(true);

    const squatTop = applied.session.exercises.find(
      (ex) => ex.definition.id === 'squat_top',
    );
    expect(squatTop?.prescribedWeightKg).toBe(120);
    expect(squatTop?.repsMin).toBe(3);
    expect(squatTop?.repsMax).toBe(4);
    expect(squatTop?.targetRirMin).toBe(2.5);
    expect(squatTop?.targetRirMax).toBe(2.5);
    expect(squatTop?.progressionBadge).toBe('AI 조정');

    const squatBackoff = applied.session.exercises.find(
      (ex) => ex.definition.id === 'squat_backoff',
    );
    expect(squatBackoff?.sets).toBe(2);
    expect(squatBackoff?.isDeloadAdjusted).toBe(true);
    expect(squatBackoff?.progressionBadge).toBe('AI 디로드');

    const splitSquat = applied.session.exercises.find(
      (ex) => ex.definition.id === 'bulgarian_split_squat',
    );
    expect(splitSquat?.usedAlternative).toBe(true);
    expect(splitSquat?.activeName).toBe('원레그 레그프레스');
    expect(splitSquat?.prescribedWeightKg).toBe(70);
  });

  it('never overwrites an in-progress session with a recorded set or a completed session log', () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();

    // Start Friday workout BEFORE AI plan arrives and record 1 set
    store.getState().startWorkout('fri', { dateISO: '2026-12-25' });
    const initialTopWeight =
      store.getState().activeSession?.exercises[0]?.sets[0]?.weightKg;
    expect(initialTopWeight).toBe(125);

    store.getState().tapCompleteCurrentSet();
    store.getState().confirmCurrentSetRir(2);

    // Session is now locked because 1 set is recorded
    expect(
      isSessionLockedForAiOverride({
        dateISO: '2026-12-25',
        dayKey: 'fri',
        templateId: 'lower_a',
        weightLogs: store.getState().weightLogs,
        activeSession: store.getState().activeSession,
      }),
    ).toBe(true);

    // Pulling AI plan must NOT mutate activeSession
    store
      .getState()
      .applyPulledAiPlan(SAMPLE_AI_PLAN, 'loaded', '2026-12-26T00:00:00Z');
    const afterPullSession = store.getState().activeSession;
    expect(afterPullSession?.exercises[0]?.sets[0]?.completed).toBe(true);
    expect(afterPullSession?.exercises[0]?.sets[0]?.weightKg).toBe(125);

    // Finish workout -> completed log locks the date as well
    store.getState().finishWorkout();
    expect(
      isSessionLockedForAiOverride({
        dateISO: '2026-12-25',
        dayKey: 'fri',
        templateId: 'lower_a',
        weightLogs: store.getState().weightLogs,
        activeSession: store.getState().activeSession,
      }),
    ).toBe(true);
  });

  it('applies AI override to unstarted sessions and respects dismiss/restore toggles', () => {
    const storage = createMemoryStorage();
    const store = createWorkoutStore(storage);
    store.getState().resetToLiveCleanState();

    store
      .getState()
      .applyPulledAiPlan(SAMPLE_AI_PLAN, 'loaded', '2026-12-26T00:00:00Z');

    // Unstarted session gets AI override (120kg top squat, 2 backoff sets)
    store.getState().startWorkout('fri', { dateISO: '2026-12-25' });
    expect(store.getState().activeSession?.exercises[0]?.sets[0]?.weightKg).toBe(
      120,
    );
    expect(store.getState().activeSession?.exercises[1]?.sets.length).toBe(2);

    // Discard and dismiss revision -> starting again uses original routine (125kg, 3 backoff sets)
    store.getState().discardActiveWorkout();
    store.getState().dismissAiPlanRevision(SAMPLE_AI_PLAN.revision);

    store.getState().startWorkout('fri', { dateISO: '2026-12-25' });
    expect(store.getState().activeSession?.exercises[0]?.sets[0]?.weightKg).toBe(
      125,
    );
    expect(store.getState().activeSession?.exercises[1]?.sets.length).toBe(3);

    // Restore revision -> AI override applies again on fresh unstarted session
    store.getState().discardActiveWorkout();
    store.getState().restoreAiPlanRevision(SAMPLE_AI_PLAN.revision);

    store.getState().startWorkout('fri', { dateISO: '2026-12-25' });
    expect(store.getState().activeSession?.exercises[0]?.sets[0]?.weightKg).toBe(
      120,
    );
  });

  it('validates AiCoachReportSchema defaults for optional nutrition, actionItems, handledRequestIds, and replyToRequests', () => {
    const minimalReport = AiCoachReportSchema.parse({
      schemaVersion: 1,
      revision: '2026-12-26T14:17:00Z',
      generatedAt: '2026-12-26T14:17:00Z',
      basedOnLogDate: '2026-12-26',
      headline: '하체 피로가 살짝 올라와 강도를 조절할 시점이에요',
      sections: {
        training: '최근 3회 세션에서 탑세트 볼륨을 안정적으로 소화했어요.',
        recovery: '수면 시간과 하체 피로를 함께 살펴볼 필요가 있어요.',
        nextFocus: '다음 세션은 RIR 2 이상 여유를 두고 진행해요.',
      },
    });

    expect(minimalReport.sections.nutrition).toBeUndefined();
    expect(minimalReport.actionItems).toEqual([]);
    expect(minimalReport.handledRequestIds).toEqual([]);
    expect(minimalReport.replyToRequests).toEqual([]);

    const parsedRequest = CoachRequestSchema.parse({
      id: 'req_1798279200000_ab12cd',
      createdAt: '2026-12-26T13:00:00.000Z',
      dateISO: '2026-12-26',
      tags: ['무릎 통증'],
      note: '내일 스쿼트 대신 상체 루틴으로 조정하고 싶어요',
    });
    expect(parsedRequest.tags).toEqual(['무릎 통증']);
  });
});
