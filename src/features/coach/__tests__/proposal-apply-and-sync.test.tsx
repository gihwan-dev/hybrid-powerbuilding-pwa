import '@testing-library/jest-dom/vitest';
import type {
  A2UISurface,
  ChatProposal,
  DailyMealTimeline,
  DailyWorkoutPlan,
  DietProfile,
  DynamicFormSchemaDef,
  SyncEventInput,
} from '@liftlog/sync-protocol';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { AppToaster } from '../../../components/ui';
import {
  hubLocalClient,
  useHubDetectionStore,
} from '../../../services/hub-local-client';
import { createRelaySyncManager } from '../../../services/relay-sync-manager';
import { saveRelaySyncConfig, saveRelaySyncMeta } from '../../../services/relay-sync-storage';
import { useWorkoutStore } from '../../../store/workout-store';
import { DietView } from '../../diet/DietView';
import { ProposalCard } from '../ProposalCard';
import {
  resetV3EntityDeletionCache,
  stopAllHubPolling,
  syncLocalHubChatAndV3State,
} from '../chat-service';

const TEST_DATE = '2026-12-29';

function buildMealTimeline(overrides?: Partial<DailyMealTimeline>): DailyMealTimeline {
  return {
    dateISO: TEST_DATE,
    revision: 3,
    targetCalories: 2200,
    targetCarbsG: 230,
    targetProteinG: 160,
    targetFatG: 65,
    updatedAt: '2026-12-29T06:00:00.000Z',
    slots: [
      {
        slotId: 'breakfast',
        timeHHMM: '08:00',
        label: '1끼 아침',
        status: 'upcoming',
        items: [
          {
            name: '현미밥',
            amountText: '150g',
            calories: 230,
            carbsG: 50,
            proteinG: 5,
            fatG: 1,
          },
          {
            name: '삶은 계란',
            amountText: '2개',
            calories: 150,
            carbsG: 1,
            proteinG: 12,
            fatG: 10,
          },
        ],
      },
      {
        slotId: 'lunch',
        timeHHMM: '12:30',
        label: '2끼 점심',
        status: 'upcoming',
        items: [
          {
            name: '닭가슴살 도시락',
            amountText: '1식',
            calories: 560,
            carbsG: 65,
            proteinG: 48,
            fatG: 11,
          },
        ],
      },
      {
        slotId: 'post_workout',
        timeHHMM: '18:00',
        label: '3끼 운동 후',
        status: 'upcoming',
        items: [
          {
            name: '바나나',
            amountText: '1개',
            calories: 105,
            carbsG: 27,
            proteinG: 1,
            fatG: 0,
          },
          {
            name: '유청 단백질',
            amountText: '1스쿱',
            calories: 120,
            carbsG: 3,
            proteinG: 24,
            fatG: 1,
          },
        ],
      },
      {
        slotId: 'dinner',
        timeHHMM: '21:30',
        label: '4끼 저녁',
        status: 'upcoming',
        items: [
          {
            name: '고구마',
            amountText: '150g',
            calories: 195,
            carbsG: 45,
            proteinG: 3,
            fatG: 0,
          },
          {
            name: '소고기 우둔살',
            amountText: '150g',
            calories: 240,
            carbsG: 0,
            proteinG: 34,
            fatG: 10,
          },
        ],
      },
    ],
    ...overrides,
  };
}

function buildWorkoutPlan(overrides?: Partial<DailyWorkoutPlan>): DailyWorkoutPlan {
  return {
    dateISO: TEST_DATE,
    revision: 2,
    title: '상체 기본 루틴',
    focusSummary: '등과 가슴 균형 훈련',
    estimatedMinutes: 45,
    safetyBadges: [],
    generatedBy: 'ai',
    generatedAt: '2026-12-29T06:00:00.000Z',
    reason: '컨디션 기반 구성',
    exercises: [
      {
        exerciseId: 'ex_row_1',
        name: '체스트 서포티드 로우',
        muscleGroup: 'back',
        sets: 3,
        repsRange: '8~10회',
        targetRir: 2,
        suggestedWeightKg: 40,
        restSeconds: 90,
        alternatives: [],
      },
    ],
    ...overrides,
  };
}

function buildDietProfile(overrides?: Partial<DietProfile>): DietProfile {
  return {
    goalSummary: '감량 근보존 목표',
    dailyCalories: 2150,
    carbsG: 220,
    proteinG: 155,
    fatG: 62,
    preferredFoods: ['현미밥', '닭가슴살'],
    avoidedFoods: [],
    mealTimes: ['08:00', '12:30', '18:00', '21:00'],
    updatedAt: '2026-12-29T06:00:00.000Z',
    ...overrides,
  };
}

function buildSchema(overrides?: Partial<DynamicFormSchemaDef>): DynamicFormSchemaDef {
  return {
    schemaId: 'wrist_checkin',
    version: 1,
    title: '손목 컨디션 체크',
    description: '프레스 동작 전 손목 불편감 기록',
    targetSurfaceId: 'checkin_form',
    createdBy: 'ai',
    createdAt: '2026-12-29T06:00:00.000Z',
    updatedAt: '2026-12-29T06:00:00.000Z',
    fields: [
      {
        key: 'wristPain',
        label: '손목 통증',
        type: 'nrs_0_10',
        safetyTag: 'joint_pain',
        bodyRegion: 'wrist',
      },
    ],
    ...overrides,
  };
}

function buildSurface(overrides?: Partial<A2UISurface>): A2UISurface {
  return {
    surfaceId: 'checkin_form',
    revision: 1,
    title: '손목 컨디션 카드',
    createdBy: 'ai',
    updatedAt: '2026-12-29T06:00:00.000Z',
    schemaId: 'wrist_checkin',
    nodes: [
      {
        id: 'card_wrist',
        type: 'SectionCard',
        props: { title: '손목 컨디션' },
        children: [
          {
            id: 'wristPain',
            type: 'NrsScale',
            props: { fieldKey: 'wristPain', label: '손목 통증' },
          },
        ],
      },
    ],
    ...overrides,
  };
}

describe('ProposalCard apply, superseded detection, eaten-meal preservation, and Hub/Relay sync', () => {
  beforeEach(() => {
    toast.dismiss();
    localStorage.clear();
    useWorkoutStore.getState().resetToLiveCleanState();
    useHubDetectionStore.getState().reset();
    stopAllHubPolling();
    resetV3EntityDeletionCache();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    toast.dismiss();
    stopAllHubPolling();
    resetV3EntityDeletionCache();
    cleanup();
    vi.restoreAllMocks();
  });

  it('keeps a never-applied meal_timeline proposal clickable even when local timeline has equal/higher revision, preserves eaten meals on apply, persists to local Hub, and survives stale Hub polls', async () => {
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    // User already has revision 5 after checking off breakfast & lunch as completed
    const existingTimeline = buildMealTimeline({
      revision: 5,
      updatedAt: '2026-12-29T07:30:00.000Z',
      slots: buildMealTimeline().slots.map((slot) =>
        slot.slotId === 'breakfast' || slot.slotId === 'lunch'
          ? { ...slot, status: 'completed' as const }
          : slot,
      ),
    });
    useWorkoutStore.getState().upsertDailyMealTimeline(existingTimeline);

    // AI sends a brand-new dinner swap proposal with STALE revision 3 and all slots marked 'upcoming'
    const dinnerSwapProposal: Extract<ChatProposal, { kind: 'meal_timeline' }> = {
      kind: 'meal_timeline',
      proposalId: 'prop_meal_dinner_swap_1',
      summary: '저녁 4끼만 오트밀 쉐이크로 교체한 식단표예요.',
      timeline: buildMealTimeline({
        revision: 3,
        targetCalories: 2180,
        updatedAt: '2026-12-29T07:00:00.000Z',
        slots: buildMealTimeline().slots.map((slot) =>
          slot.slotId === 'dinner'
            ? {
                slotId: 'dinner',
                timeHHMM: '21:00',
                label: '4끼 저녁 대체',
                status: 'upcoming',
                adjustedBy: 'ai',
                items: [
                  {
                    name: '귀리 오트밀',
                    amountText: '50g',
                    calories: 190,
                    carbsG: 34,
                    proteinG: 7,
                    fatG: 3,
                  },
                  {
                    name: '프로틴 쉐이크',
                    amountText: '1잔',
                    calories: 130,
                    carbsG: 4,
                    proteinG: 25,
                    fatG: 2,
                  },
                ],
              }
            : { ...slot, status: 'upcoming' },
        ),
      }),
    };

    const upsertSpy = vi
      .spyOn(hubLocalClient, 'upsertV3Entity')
      .mockResolvedValue({
        ok: true,
        entityType: 'daily_meal_timeline',
        entityKey: TEST_DATE,
        updatedAt: '2026-12-29T08:05:00.000Z',
      });

    render(
      <>
        <AppToaster />
        <ProposalCard proposal={dinnerSwapProposal} />
      </>,
    );

    // Never-applied proposal MUST be enabled and clickable (NEVER '이미 적용됨 (상위 수정됨)')
    const applyBtn = screen.getByRole('button', {
      name: '오늘 식단에 바로 적용하기',
    });
    expect(applyBtn).toBeEnabled();
    expect(screen.queryByText(/상위 수정됨/)).not.toBeInTheDocument();

    fireEvent.click(applyBtn);

    // Immediately reflected in store with monotonic revision > 5, new dinner, and eaten breakfast/lunch preserved
    const afterApply =
      useWorkoutStore.getState().dailyMealTimelines[TEST_DATE]!;
    expect(afterApply.revision).toBe(6);
    expect(Date.parse(afterApply.updatedAt)).toBeGreaterThan(
      Date.parse(existingTimeline.updatedAt),
    );
    expect(afterApply.targetCalories).toBe(2180);
    expect(
      afterApply.slots.find((s) => s.slotId === 'breakfast')?.status,
    ).toBe('completed');
    expect(afterApply.slots.find((s) => s.slotId === 'lunch')?.status).toBe(
      'completed',
    );
    const updatedDinner = afterApply.slots.find((s) => s.slotId === 'dinner');
    expect(updatedDinner?.timeHHMM).toBe('21:00');
    expect(updatedDinner?.items[0]?.name).toBe('귀리 오트밀');

    // Local Hub persistence called with the merged timeline
    expect(upsertSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:4318',
      expect.objectContaining({
        entityType: 'daily_meal_timeline',
        entityKey: TEST_DATE,
        payload: expect.objectContaining({
          revision: 6,
          targetCalories: 2180,
        }),
      }),
    );

    // Button transitions to disabled '적용 완료'
    expect(screen.getByRole('button', { name: '적용 완료' })).toBeDisabled();

    // Subsequent stale Hub poll returning Hub's old revision 2 timeline MUST NOT roll back
    vi.spyOn(hubLocalClient, 'getChatMessages').mockResolvedValue({
      messages: [],
    });
    vi.spyOn(hubLocalClient, 'getV3State').mockResolvedValue({
      dailyWorkoutPlans: {},
      dailyMealTimelines: {
        [TEST_DATE]: buildMealTimeline({
          revision: 2,
          targetCalories: 2100,
          updatedAt: '2026-12-29T05:25:00.000Z',
        }),
      },
      dietProfile: null,
      a2uiSurfaces: {},
      dynamicFormSchemas: {},
      recentDynamicRecords: [],
      lastPulledSeq: 4,
    });

    await act(async () => {
      await syncLocalHubChatAndV3State('http://127.0.0.1:4318');
    });

    expect(
      useWorkoutStore.getState().dailyMealTimelines[TEST_DATE]?.revision,
    ).toBe(6);
    expect(
      useWorkoutStore
        .getState()
        .dailyMealTimelines[TEST_DATE]?.slots.find((s) => s.slotId === 'dinner')
        ?.items[0]?.name,
    ).toBe('귀리 오트밀');

    // Only AFTER this applied proposal is modified further does it transition to '적용됨 (이후 수정됨)'
    act(() => {
      useWorkoutStore.getState().upsertDailyMealTimeline({
        ...afterApply,
        revision: afterApply.revision + 1,
        updatedAt: '2026-12-29T21:10:00.000Z',
        slots: afterApply.slots.map((s) =>
          s.slotId === 'dinner' ? { ...s, status: 'completed' as const } : s,
        ),
      });
    });

    const supersededBtn = screen.getByRole('button', {
      name: '적용됨 (이후 수정됨)',
    });
    expect(supersededBtn).toBeDisabled();

    // Clicking the lingering toast Undo after a subsequent edit must NOT overwrite the newer edit
    const undoBtn = await screen.findByRole('button', { name: '되돌리기' });
    fireEvent.click(undoBtn);
    expect(
      useWorkoutStore
        .getState()
        .dailyMealTimelines[TEST_DATE]?.slots.find((s) => s.slotId === 'dinner')
        ?.status,
    ).toBe('completed');
  });

  it('preserves completed meals and manually skipped meals even when AI proposes a partial meal timeline omitting earlier slots', () => {
    const existing = buildMealTimeline({
      revision: 4,
      updatedAt: '2026-12-29T13:00:00.000Z',
      slots: [
        {
          slotId: 'slot_morning',
          timeHHMM: '08:00',
          label: '1끼 아침',
          status: 'completed',
          adjustedBy: 'manual',
          note: '직접 기록',
          items: [
            {
              name: '그릭요거트 볼',
              amountText: '1그릇',
              calories: 420,
              carbsG: 45,
              proteinG: 32,
              fatG: 10,
            },
          ],
        },
        {
          slotId: 'slot_noon',
          timeHHMM: '12:30',
          label: '2끼 점심',
          status: 'skipped',
          adjustedBy: 'manual',
          note: '회의로 건너뜀',
          items: [],
        },
        {
          slotId: 'slot_evening',
          timeHHMM: '21:30',
          label: '4끼 저녁',
          status: 'upcoming',
          items: [
            {
              name: '기존 저녁 메뉴',
              amountText: '1식',
              calories: 550,
              carbsG: 60,
              proteinG: 40,
              fatG: 15,
            },
          ],
        },
      ],
    });
    useWorkoutStore.getState().upsertDailyMealTimeline(existing);

    // Partial AI proposal only includes noon (as upcoming) and new dinner, omitting breakfast completely
    const partialProposal: Extract<ChatProposal, { kind: 'meal_timeline' }> = {
      kind: 'meal_timeline',
      proposalId: 'prop_partial_dinner_only',
      summary: '저녁만 가볍게 변경한 부분 제안',
      timeline: {
        dateISO: TEST_DATE,
        revision: 1,
        targetCalories: 2050,
        targetCarbsG: 210,
        targetProteinG: 150,
        targetFatG: 58,
        updatedAt: '2026-12-29T12:00:00.000Z',
        slots: [
          {
            slotId: 'slot_noon',
            timeHHMM: '12:30',
            label: '2끼 점심',
            status: 'upcoming',
            items: [
              {
                name: '샐러드',
                amountText: '1팩',
                calories: 300,
                carbsG: 20,
                proteinG: 25,
                fatG: 10,
              },
            ],
          },
          {
            slotId: 'dinner_alt',
            timeHHMM: '20:30',
            label: '4끼 저녁',
            status: 'upcoming',
            adjustedBy: 'ai',
            items: [
              {
                name: '연어 포케',
                amountText: '1그릇',
                calories: 520,
                carbsG: 55,
                proteinG: 38,
                fatG: 14,
              },
            ],
          },
        ],
      },
    };

    render(<ProposalCard proposal={partialProposal} />);
    fireEvent.click(
      screen.getByRole('button', { name: '오늘 식단에 바로 적용하기' }),
    );

    const saved = useWorkoutStore.getState().dailyMealTimelines[TEST_DATE]!;
    expect(saved.revision).toBe(5);
    expect(saved.slots.map((s) => s.slotId)).toEqual([
      'slot_morning',
      'slot_noon',
      'dinner_alt',
    ]);
    expect(saved.slots[0]?.status).toBe('completed');
    expect(saved.slots[0]?.items[0]?.name).toBe('그릭요거트 볼');
    expect(saved.slots[1]?.status).toBe('skipped');
    expect(saved.slots[2]?.items[0]?.name).toBe('연어 포케');
  });

  it('handles all 6 proposal types consistently without false superseded locks, persists each to local Hub, and supports clean Undo without Hub resurrection', async () => {
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    const store = useWorkoutStore.getState();
    // Seed existing higher revisions / newer timestamps across all entities
    store.upsertDailyWorkoutPlan(
      buildWorkoutPlan({
        revision: 4,
        title: '기존 운동',
        generatedAt: '2026-12-29T10:00:00.000Z',
      }),
    );
    store.upsertDailyMealTimeline(
      buildMealTimeline({
        revision: 4,
        updatedAt: '2026-12-29T10:00:00.000Z',
      }),
    );
    store.setDietProfile(
      buildDietProfile({
        goalSummary: '기존 목표',
        dailyCalories: 2300,
        updatedAt: '2026-12-29T10:00:00.000Z',
      }),
    );
    store.upsertDynamicFormSchema(
      buildSchema({
        version: 3,
        title: '기존 손목 스키마',
        updatedAt: '2026-12-29T10:00:00.000Z',
      }),
    );
    store.upsertA2uiSurface(
      buildSurface({
        revision: 3,
        title: '기존 손목 서피스',
        updatedAt: '2026-12-29T10:00:00.000Z',
      }),
    );

    const proposals: ChatProposal[] = [
      {
        kind: 'workout_plan',
        proposalId: 'prop_all_wk',
        summary: '새 운동 제안',
        plan: buildWorkoutPlan({
          revision: 2,
          title: '하체 보강 루틴',
          generatedAt: '2026-12-29T08:00:00.000Z',
        }),
      },
      {
        kind: 'meal_timeline',
        proposalId: 'prop_all_meal',
        summary: '새 식단 제안',
        timeline: buildMealTimeline({
          revision: 2,
          targetCalories: 2050,
          updatedAt: '2026-12-29T08:00:00.000Z',
        }),
      },
      {
        kind: 'diet_profile',
        proposalId: 'prop_all_diet',
        summary: '새 식단 목표 제안',
        profile: buildDietProfile({
          goalSummary: '새 감량 목표',
          dailyCalories: 2050,
          updatedAt: '2026-12-29T08:00:00.000Z',
        }),
      },
      {
        kind: 'cycle_direction',
        proposalId: 'prop_all_cycle',
        summary: '새 사이클 제안',
        proposal: {
          proposalId: 'cycle_new_hypertrophy',
          createdAt: '2026-12-29T08:00:00.000Z',
          recommendedPhase: 'hypertrophy',
          plannedWeeks: 5,
          title: '근비대 5주 전환',
          rationaleMetrics: ['회복 양호'],
          weeklyAdjustments: {
            repRange: '8~12회',
            rirTarget: 'RIR 2',
            volumeBand: '주 12~16세트',
            hiitPerWeek: '주 1회',
            dietAlignment: '유지 이상',
          },
          alternatives: [],
          expiresAt: '2027-01-05',
        },
      },
      {
        kind: 'dynamic_form_schema',
        proposalId: 'prop_all_schema',
        summary: '새 스키마 제안',
        schema: buildSchema({
          version: 1,
          title: '개선된 손목 스키마',
          updatedAt: '2026-12-29T08:00:00.000Z',
        }),
      },
      {
        kind: 'a2ui_surface',
        proposalId: 'prop_all_surface',
        summary: '새 서피스 제안',
        surface: buildSurface({
          revision: 1,
          title: '개선된 손목 서피스',
          updatedAt: '2026-12-29T08:00:00.000Z',
        }),
      },
    ];

    const upsertSpy = vi
      .spyOn(hubLocalClient, 'upsertV3Entity')
      .mockResolvedValue({
        ok: true,
        entityType: 'daily_meal_timeline',
        entityKey: TEST_DATE,
        updatedAt: '2026-12-29T10:05:00.000Z',
      });

    render(
      <>
        <AppToaster />
        {proposals.map((p) => (
          <ProposalCard key={p.proposalId} proposal={p} />
        ))}
      </>,
    );

    // None of the 6 never-applied proposals may be disabled or show superseded
    expect(screen.queryByText(/이후 수정됨|상위 수정됨/)).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: '오늘 운동으로 적용하기' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: '오늘 식단에 바로 적용하기' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: '식단 목표로 저장하기' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: '이번 사이클로 적용하기' }),
    );
    const addFormButtons = screen.getAllByRole('button', {
      name: '화면에 바로 추가하기',
    });
    expect(addFormButtons).toHaveLength(2);
    fireEvent.click(addFormButtons[0]!);
    fireEvent.click(addFormButtons[1]!);

    const next = useWorkoutStore.getState();
    expect(next.dailyWorkoutPlans[TEST_DATE]?.title).toBe('하체 보강 루틴');
    expect(next.dailyWorkoutPlans[TEST_DATE]?.revision).toBe(5);
    expect(next.dailyMealTimelines[TEST_DATE]?.targetCalories).toBe(2050);
    expect(next.dailyMealTimelines[TEST_DATE]?.revision).toBe(5);
    expect(next.dietProfile?.goalSummary).toBe('새 감량 목표');
    expect(next.activeCycle?.proposalId).toBe('cycle_new_hypertrophy');
    expect(next.dynamicFormSchemas.wrist_checkin?.title).toBe('개선된 손목 스키마');
    expect(next.dynamicFormSchemas.wrist_checkin?.version).toBe(4);
    expect(next.a2uiSurfaces.checkin_form?.title).toBe('개선된 손목 서피스');
    expect(next.a2uiSurfaces.checkin_form?.revision).toBe(4);

    // Every single one of the 6 entity types persisted to local Hub
    const upsertedTypes = new Set(
      upsertSpy.mock.calls.map((call) => call[1].entityType),
    );
    expect(upsertedTypes).toEqual(
      new Set([
        'daily_workout_plan',
        'daily_meal_timeline',
        'diet_profile',
        'active_cycle',
        'dynamic_form_schema',
        'a2ui_surface',
      ]),
    );

    // All 6 cards now show disabled '적용 완료'
    const doneButtons = screen.getAllByRole('button', { name: '적용 완료' });
    expect(doneButtons).toHaveLength(6);
    doneButtons.forEach((btn) => expect(btn).toBeDisabled());
  });

  it('prevents stale Hub snapshot from resurrecting an entity that was just removed via proposal Undo', async () => {
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    vi.spyOn(hubLocalClient, 'upsertV3Entity').mockResolvedValue({
      ok: true,
      entityType: 'daily_meal_timeline',
      entityKey: TEST_DATE,
      updatedAt: '2026-12-29T11:00:00.000Z',
    });
    const deleteSpy = vi
      .spyOn(hubLocalClient, 'deleteV3Entity')
      .mockResolvedValue({
        ok: true,
        entityType: 'daily_meal_timeline',
        entityKey: TEST_DATE,
        deletedAt: '2026-12-29T11:00:01.000Z',
      });

    const proposal: Extract<ChatProposal, { kind: 'meal_timeline' }> = {
      kind: 'meal_timeline',
      proposalId: 'prop_fresh_undo',
      summary: '신규 식단 제안',
      timeline: buildMealTimeline({
        revision: 1,
        updatedAt: '2026-12-29T09:00:00.000Z',
      }),
    };

    render(
      <>
        <AppToaster />
        <ProposalCard proposal={proposal} />
      </>,
    );

    fireEvent.click(
      screen.getByRole('button', { name: '오늘 식단에 바로 적용하기' }),
    );
    const appliedTimeline =
      useWorkoutStore.getState().dailyMealTimelines[TEST_DATE]!;
    expect(appliedTimeline).toBeDefined();

    // Undo removes the newly created timeline and notifies local Hub
    const undoBtn = await screen.findByRole('button', { name: '되돌리기' });
    fireEvent.click(undoBtn);

    await waitFor(() => {
      expect(
        useWorkoutStore.getState().dailyMealTimelines[TEST_DATE],
      ).toBeUndefined();
    });
    expect(deleteSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:4318',
      expect.objectContaining({
        entityType: 'daily_meal_timeline',
        entityKey: TEST_DATE,
      }),
    );

    // Card returns to clickable '오늘 식단에 바로 적용하기'
    expect(
      screen.getByRole('button', { name: '오늘 식단에 바로 적용하기' }),
    ).toBeEnabled();

    // An in-flight stale GET /api/v3/state must NOT resurrect the undone timeline
    vi.spyOn(hubLocalClient, 'getChatMessages').mockResolvedValue({
      messages: [],
    });
    vi.spyOn(hubLocalClient, 'getV3State').mockResolvedValue({
      dailyWorkoutPlans: {},
      dailyMealTimelines: { [TEST_DATE]: appliedTimeline },
      dietProfile: null,
      a2uiSurfaces: {},
      dynamicFormSchemas: {},
      recentDynamicRecords: [],
      lastPulledSeq: 5,
    });

    await act(async () => {
      await syncLocalHubChatAndV3State('http://127.0.0.1:4318');
    });

    expect(
      useWorkoutStore.getState().dailyMealTimelines[TEST_DATE],
    ).toBeUndefined();
  });

  it('keeps freshly applied meal_timeline proposal protected against older remote events during Relay syncNow', async () => {
    const oldRemoteTimeline = buildMealTimeline({
      revision: 3,
      targetCalories: 2100,
      updatedAt: '2026-12-29T05:30:00.000Z',
    });

    saveRelaySyncConfig({
      relayUrl: 'https://relay.example.test',
      deviceId: 'dev_client_1',
      deviceToken: 'tok_client_test_123456',
      deviceName: 'Test Browser',
      pairedAt: '2026-12-29T05:00:00.000Z',
      enabled: true,
    });
    saveRelaySyncMeta({
      lastServerSeq: 1,
      initialPullCompleted: true,
      syncedHashes: {},
      entityUpdatedAt: {
        [`daily_meal_timeline:${TEST_DATE}`]: '2026-12-29T05:30:00.000Z',
      },
      lastSyncAt: '2026-12-29T05:30:00.000Z',
      lastError: null,
      needsRepairing: false,
    });

    useWorkoutStore.getState().upsertDailyMealTimeline(oldRemoteTimeline);

    // Apply proposal whose LLM-emitted updatedAt is OLDER than remote's 05:30Z
    const proposal: Extract<ChatProposal, { kind: 'meal_timeline' }> = {
      kind: 'meal_timeline',
      proposalId: 'prop_relay_stale_ts',
      summary: '저녁 교체 제안',
      timeline: buildMealTimeline({
        revision: 2,
        targetCalories: 2185,
        updatedAt: '2026-12-29T05:20:00.000Z',
      }),
    };

    render(<ProposalCard proposal={proposal} />);
    fireEvent.click(
      screen.getByRole('button', { name: '오늘 식단에 바로 적용하기' }),
    );

    const pushedEvents: Array<{ entityType: string; payload: unknown }> = [];
    const manager = createRelaySyncManager({
      store: useWorkoutStore,
      client: {
        claimPairingCode: vi.fn(),
        pullEvents: vi.fn(async () => ({
          events: [
            {
              eventId: 'evt_remote_old_meal',
              serverSeq: 2,
              deviceId: 'hub_1',
              entityType: 'daily_meal_timeline' as const,
              entityKey: TEST_DATE,
              payload: oldRemoteTimeline as unknown as Record<string, unknown>,
              deleted: false,
              clientUpdatedAt: '2026-12-29T05:30:00.000Z',
              receivedAt: '2026-12-29T05:30:01.000Z',
            },
          ],
          latestSeq: 2,
          hasMore: false,
        })),
        pushEvents: vi.fn(
          async (_cfg, events: readonly SyncEventInput[]) => {
          for (const ev of events) {
            pushedEvents.push({
              entityType: ev.entityType,
              payload: ev.payload,
            });
          }
          return {
            acceptedCount: events.length,
            duplicateCount: 0,
            latestSeq: 3,
            events: events.map((ev, idx) => ({
              eventId: ev.eventId,
              serverSeq: 3 + idx,
              duplicate: false,
            })),
          };
        }),
        issueWsTicket: vi.fn(),
      },
      isOnline: () => true,
    });

    await manager.syncNow();

    // Freshly applied 2185 kcal timeline MUST NOT be overwritten by older 2100 kcal Relay event
    expect(
      useWorkoutStore.getState().dailyMealTimelines[TEST_DATE]?.targetCalories,
    ).toBe(2185);
    expect(
      pushedEvents.some(
        (ev) =>
          ev.entityType === 'daily_meal_timeline' &&
          (ev.payload as { targetCalories?: number })?.targetCalories === 2185,
      ),
    ).toBe(true);
  });

  it('persists manual meal check-off (먹었어요) to local Hub immediately so Hub stays in sync', () => {
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    const upsertSpy = vi
      .spyOn(hubLocalClient, 'upsertV3Entity')
      .mockResolvedValue({
        ok: true,
        entityType: 'daily_meal_timeline',
        entityKey: TEST_DATE,
        updatedAt: '2026-12-29T08:30:00.000Z',
      });

    // Use local today ISO so DietView selects this timeline on '오늘' tab
    const now = new Date();
    const todayISO = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    useWorkoutStore.getState().upsertDailyMealTimeline(
      buildMealTimeline({
        dateISO: todayISO,
        revision: 2,
      }),
    );

    render(<DietView onOpenSettings={vi.fn()} />);

    const eatButtons = screen.getAllByRole('button', { name: '먹었어요' });
    fireEvent.click(eatButtons[0]!);

    expect(upsertSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:4318',
      expect.objectContaining({
        entityType: 'daily_meal_timeline',
        entityKey: todayISO,
        payload: expect.objectContaining({
          revision: 3,
        }),
      }),
    );

    const saved = useWorkoutStore.getState().dailyMealTimelines[todayISO]!;
    expect(saved.slots.find((s) => s.slotId === 'breakfast')?.status).toBe(
      'completed',
    );
  });
});
