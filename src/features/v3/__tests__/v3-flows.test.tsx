import type {
  A2UISurface,
  ChatMessage,
  DailyMealTimeline,
  DailyWorkoutPlan,
  DynamicFormSchemaDef,
} from '@liftlog/sync-protocol';
import '@testing-library/jest-dom/vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { useToastStore } from '../../../components/ui';
import { clearGitHubSyncConfig } from '../../../services/github-sync-storage';
import { useHubDetectionStore } from '../../../services/hub-local-client';
import { relaySyncManager } from '../../../services/relay-sync-manager';
import { useWorkoutStore } from '../../../store/workout-store';

const FORBIDDEN_BRAND_REGEX = new RegExp(
  `${['\uD1A0', '\uC2A4'].join('')}|${['t', 'o', 's', 's'].join('')}`,
  'i',
);

function assertCleanV3Ui(root: HTMLElement) {
  const text = root.textContent ?? '';
  expect(text).not.toContain('\u00B7');
  expect(text).not.toContain('\u2014');
  expect(FORBIDDEN_BRAND_REGEX.test(text)).toBe(false);
  expect(/\p{Extended_Pictographic}/u.test(text)).toBe(false);

  root.querySelectorAll('*').forEach((el) => {
    const className =
      typeof el.className === 'string'
        ? el.className
        : (el.getAttribute('class') ?? '');
    expect(className).not.toMatch(/\bborder-l-/);
    expect(className).not.toContain('transition-all');
  });
}

function mockViewportDesktop(desktop: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: desktop && query.includes('1024px'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

const SAMPLE_DATE = '2026-12-29';

const SAMPLE_WORKOUT_PLAN: DailyWorkoutPlan = {
  dateISO: SAMPLE_DATE,
  revision: 1,
  title: '상체 푸시 집중 루틴',
  focusSummary: '하체 피로와 무릎 컨디션을 반영해 상체 푸시 중심으로 구성했어요',
  estimatedMinutes: 50,
  cyclePhase: 'cut_retention',
  safetyBadges: ['무릎 보호 적용'],
  generatedBy: 'ai',
  generatedAt: '2026-12-29T08:00:00.000Z',
  reason: '무릎 통증 기록을 반영해 스쿼트를 제외하고 상체 푸시로 구성했어요.',
  exercises: [
    {
      exerciseId: 'incline_db_press',
      name: '인클라인 덤벨 프레스',
      muscleGroup: 'chest',
      sets: 2,
      repsRange: '8~10회',
      targetRir: 2,
      suggestedWeightKg: 26,
      restSeconds: 75,
      alternatives: ['덤벨 벤치프레스'],
    },
    {
      exerciseId: 'cable_row',
      name: '케이블 로우',
      muscleGroup: 'back',
      sets: 2,
      repsRange: '10~12회',
      targetRir: 2,
      suggestedWeightKg: 45,
      restSeconds: 60,
      alternatives: [],
    },
  ],
};

const SAMPLE_MEAL_TIMELINE: DailyMealTimeline = {
  dateISO: SAMPLE_DATE,
  revision: 1,
  targetCalories: 2150,
  targetCarbsG: 220,
  targetProteinG: 150,
  targetFatG: 60,
  updatedAt: '2026-12-29T08:00:00.000Z',
  slots: [
    {
      slotId: 'slot_breakfast',
      timeHHMM: '08:00',
      label: '아침',
      status: 'completed',
      items: [
        {
          name: '그릭요거트',
          amountText: '150g',
          calories: 380,
          carbsG: 42,
          proteinG: 32,
          fatG: 8,
        },
      ],
    },
    {
      slotId: 'slot_lunch',
      timeHHMM: '12:30',
      label: '점심',
      status: 'upcoming',
      items: [
        {
          name: '닭가슴살 현미밥',
          amountText: '1인분',
          calories: 620,
          carbsG: 68,
          proteinG: 48,
          fatG: 14,
        },
      ],
    },
    {
      slotId: 'slot_dinner',
      timeHHMM: '20:00',
      label: '저녁',
      status: 'upcoming',
      items: [
        {
          name: '연어 스테이크와 고구마',
          amountText: '1인분',
          calories: 540,
          carbsG: 50,
          proteinG: 42,
          fatG: 18,
        },
      ],
    },
  ],
};

const SHOULDER_PAIN_SCHEMA: DynamicFormSchemaDef = {
  schemaId: 'shoulder_checkin',
  version: 1,
  title: '어깨 컨디션 추가 체크',
  description: '어깨 불편감을 0에서 10 사이로 기록해요',
  targetSurfaceId: 'checkin_form',
  createdBy: 'ai',
  createdAt: '2026-12-29T09:00:00.000Z',
  updatedAt: '2026-12-29T09:00:00.000Z',
  fields: [
    {
      key: 'shoulderPain',
      label: '어깨 통증 (NRS)',
      type: 'nrs_0_10',
      required: true,
      safetyTag: 'joint_pain',
      bodyRegion: 'shoulder',
    },
  ],
};

const SHOULDER_PAIN_SURFACE: A2UISurface = {
  surfaceId: 'checkin_form',
  revision: 1,
  title: '어깨 컨디션 추가 체크',
  createdBy: 'ai',
  updatedAt: '2026-12-29T09:00:00.000Z',
  schemaId: 'shoulder_checkin',
  nodes: [
    {
      id: 'shoulder_card',
      type: 'SectionCard',
      props: {
        title: '어깨 컨디션 추가 체크',
        badge: 'AI 맞춤',
      },
      children: [
        {
          id: 'shoulderPain',
          type: 'NrsScale',
          props: {
            fieldKey: 'shoulderPain',
            label: '어깨 통증 (NRS)',
          },
        },
      ],
    },
  ],
};

describe('Liftlog v3 Phase 3 core end-to-end UI flows', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 29, 10, 0, 0));
    mockViewportDesktop(false);
    relaySyncManager.disconnect();
    clearGitHubSyncConfig();
    useHubDetectionStore.getState().reset();
    useToastStore.getState().dismiss();
    useWorkoutStore.getState().resetToLiveCleanState();
  });

  afterEach(() => {
    cleanup();
    mockViewportDesktop(false);
    relaySyncManager.disconnect();
    clearGitHubSyncConfig();
    useHubDetectionStore.getState().reset();
    useToastStore.getState().dismiss();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('1. starts dynamic workout from TodayView, checks off sets, completes workout, and saves feedback', () => {
    useWorkoutStore.getState().upsertDailyWorkoutPlan(SAMPLE_WORKOUT_PLAN);
    const { container } = render(<App />);

    expect(screen.getByText('상체 푸시 집중 루틴')).toBeInTheDocument();
    expect(screen.getByText('무릎 보호 적용')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '오늘 운동 시작하기' }));

    const sessionRegion = screen.getByRole('region', {
      name: '동적 오늘의 운동 실행',
    });
    expect(within(sessionRegion).getByText('인클라인 덤벨 프레스')).toBeInTheDocument();

    // Check off set 1 -> triggers rest timer bar
    fireEvent.click(
      within(sessionRegion).getByRole('button', {
        name: '인클라인 덤벨 프레스 1세트 완료',
      }),
    );
    expect(
      within(sessionRegion).getByRole('region', { name: '휴식 타이머' }),
    ).toBeInTheDocument();

    // Finish workout -> WorkoutCompleteView
    fireEvent.click(
      within(sessionRegion).getByRole('button', {
        name: '운동 완료하고 AI 피드백 받기',
      }),
    );

    const completeRegion = screen.getByRole('region', {
      name: '운동 완료 및 AI 피드백',
    });
    expect(
      within(completeRegion).getByText('오늘도 목표를 달성했어요'),
    ).toBeInTheDocument();
    expect(within(completeRegion).getByText('1/2')).toBeInTheDocument();

    // Pick post-workout condition chip and save note to store
    fireEvent.click(
      within(completeRegion).getByRole('button', { name: '매우 좋음' }),
    );
    const savedLogs = useWorkoutStore.getState().weightLogs;
    expect(savedLogs).toHaveLength(1);
    expect(savedLogs[0]?.note).toBe('운동 후 컨디션: 매우 좋음');

    assertCleanV3Ui(document.body);

    fireEvent.click(
      within(completeRegion).getByRole('button', { name: '오늘 홈으로 돌아가기' }),
    );
    expect(
      screen.queryByRole('region', { name: '운동 완료 및 AI 피드백' }),
    ).not.toBeInTheDocument();
    assertCleanV3Ui(container);
  });

  it('2. marks meal eaten in DietView, edits manually in MealAdjustSheet, and sends AI redistribution request', async () => {
    useWorkoutStore.getState().upsertDailyMealTimeline(SAMPLE_MEAL_TIMELINE);
    render(<App />);

    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: '식단' }));

    expect(
      screen.getByRole('heading', { name: '오늘 식단 시간표' }),
    ).toBeInTheDocument();

    // 1-tap 먹었어요 on lunch slot
    const lunchCard = screen.getByRole('article', { name: '12:30 점심' });
    fireEvent.click(within(lunchCard).getByRole('button', { name: '먹었어요' }));
    expect(
      useWorkoutStore
        .getState()
        .dailyMealTimelines[SAMPLE_DATE]?.slots.find(
          (s) => s.slotId === 'slot_lunch',
        )?.status,
    ).toBe('completed');

    // Open MealAdjustSheet on dinner slot -> manual edit tab -> update item & save
    const dinnerCard = screen.getByRole('article', { name: '20:00 저녁' });
    fireEvent.click(within(dinnerCard).getByRole('button', { name: '조정하기' }));

    const adjustDialog = screen.getByRole('dialog', {
      name: '20:00 저녁 조정하기',
    });
    fireEvent.click(within(adjustDialog).getByRole('tab', { name: '직접 수정하기' }));
    fireEvent.change(within(adjustDialog).getByLabelText('음식 1 이름'), {
      target: { value: '두부 샐러드' },
    });
    fireEvent.change(within(adjustDialog).getByLabelText('음식 1 칼로리'), {
      target: { value: '420' },
    });
    fireEvent.click(within(adjustDialog).getByRole('button', { name: '저장하기' }));

    expect(
      useWorkoutStore
        .getState()
        .dailyMealTimelines[SAMPLE_DATE]?.slots.find(
          (s) => s.slotId === 'slot_dinner',
        )?.items[0]?.name,
    ).toBe('두부 샐러드');

    // Reopen MealAdjustSheet -> AI redistribution tab -> send AI chat request
    const updatedDinnerCard = screen.getByRole('article', {
      name: '20:00 저녁',
    });
    fireEvent.click(
      within(updatedDinnerCard).getByRole('button', { name: '조정하기' }),
    );
    const aiDialog = screen.getByRole('dialog', {
      name: '20:00 저녁 조정하기',
    });
    fireEvent.click(
      within(aiDialog).getByRole('button', { name: '다른 메뉴 먹었어요' }),
    );
    fireEvent.change(
      within(aiDialog).getByLabelText('자세한 상황을 알려주시면 더 정확해요'),
      { target: { value: '편의점 김밥과 두유를 먹었어' } },
    );
    fireEvent.click(
      within(aiDialog).getByRole('button', { name: 'AI로 남은 식단 재분배하기' }),
    );

    await waitFor(() => {
      expect(
        useWorkoutStore
          .getState()
          .chatMessages.some((m) => m.text.includes('편의점 김밥과 두유를 먹었어')),
      ).toBe(true);
    });

    assertCleanV3Ui(document.body);
  });

  it('3. applies workout_plan, meal_timeline, dynamic_form_schema + a2ui_surface proposals in AI Coach and supports 1-tap undo', async () => {
    const aiReply: ChatMessage = {
      messageId: 'msg_ai_proposals_1',
      role: 'assistant',
      text: '요청하신 오늘 운동, 식단 시간표, 어깨 통증 체크인 폼을 모두 준비했어요.',
      createdAt: '2026-12-29T09:05:00.000Z',
      proposals: [
        {
          kind: 'workout_plan',
          proposalId: 'prop_workout_1',
          summary: '무릎 보호 상체 푸시 루틴',
          plan: SAMPLE_WORKOUT_PLAN,
        },
        {
          kind: 'meal_timeline',
          proposalId: 'prop_meal_1',
          summary: '점심 반영 오늘 식단 시간표',
          timeline: SAMPLE_MEAL_TIMELINE,
        },
        {
          kind: 'dynamic_form_schema',
          proposalId: 'prop_schema_1',
          summary: '어깨 통증 NRS 체크인 스키마',
          schema: SHOULDER_PAIN_SCHEMA,
        },
        {
          kind: 'a2ui_surface',
          proposalId: 'prop_surface_1',
          summary: '신체 체크인 시트에 어깨 통증 폼 추가',
          surface: SHOULDER_PAIN_SURFACE,
        },
      ],
    };
    useWorkoutStore.getState().appendChatMessage(aiReply);

    render(<App />);

    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: 'AI 코치' }));

    // Apply workout_plan
    fireEvent.click(
      screen.getByRole('button', { name: '오늘 운동으로 적용하기' }),
    );
    expect(
      useWorkoutStore.getState().dailyWorkoutPlans[SAMPLE_DATE]?.title,
    ).toBe('상체 푸시 집중 루틴');

    // Apply meal_timeline
    fireEvent.click(
      screen.getByRole('button', { name: '오늘 식단에 바로 적용하기' }),
    );
    expect(
      useWorkoutStore.getState().dailyMealTimelines[SAMPLE_DATE]?.slots,
    ).toHaveLength(3);

    // Apply a2ui_surface (automatically applies linked dynamic_form_schema too)
    const addButtons = screen.getAllByRole('button', {
      name: '화면에 바로 추가하기',
    });
    expect(addButtons.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(addButtons[1]!);

    expect(
      useWorkoutStore.getState().a2uiSurfaces.checkin_form?.schemaId,
    ).toBe('shoulder_checkin');
    expect(
      useWorkoutStore.getState().dynamicFormSchemas.shoulder_checkin,
    ).toBeDefined();

    // Sonner toast exposes 1-tap '되돌리기' button which restores prior empty state (newest toast is at index 0 or last)
    const undoButtons = await screen.findAllByRole('button', {
      name: '되돌리기',
    });
    const latestUndoBtn = undoButtons.find((btn) =>
      btn
        .closest('[data-sonner-toast]')
        ?.textContent?.includes('신체 체크인 폼에 바로 추가했어요'),
    );
    expect(latestUndoBtn).toBeDefined();
    fireEvent.click(latestUndoBtn!);

    await waitFor(() => {
      expect(useWorkoutStore.getState().a2uiSurfaces.checkin_form).toBeUndefined();
      expect(
        useWorkoutStore.getState().dynamicFormSchemas.shoulder_checkin,
      ).toBeUndefined();
    });

    assertCleanV3Ui(document.body);
  });

  it('4. renders AI-added shoulder pain (NRS) dynamic form inside BodyCheckInSheet and reflects it in Dashboard 14-day joint safety metric', () => {
    act(() => {
      useWorkoutStore.getState().upsertDynamicFormSchema(SHOULDER_PAIN_SCHEMA);
      useWorkoutStore.getState().upsertA2uiSurface(SHOULDER_PAIN_SURFACE);
    });

    render(<App />);

    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: '대시보드' }));

    // Initially safe
    const jointCard = screen.getByLabelText('14일 관절 안전');
    expect(within(jointCard).getByText('통증 없음 (안전)')).toBeInTheDocument();

    // Open BodyCheckInSheet
    fireEvent.click(screen.getByRole('button', { name: '신체 체크인' }));
    const dialog = screen.getByRole('dialog', { name: '신체 체크인' });

    // AI-added shoulder pain NRS scale appears inside BodyCheckInSheet
    expect(within(dialog).getByText('어깨 통증 (NRS)')).toBeInTheDocument();
    fireEvent.click(
      within(dialog).getByRole('button', { name: '어깨 통증 (NRS) 5점' }),
    );

    // Unified save validates & saves both core check-in and dynamic shoulder pain record
    fireEvent.click(
      within(dialog).getByRole('button', {
        name: '체크인 저장하고 AI 반영하기',
      }),
    );

    expect(useWorkoutStore.getState().dynamicRecords).toHaveLength(1);
    expect(useWorkoutStore.getState().dynamicRecords[0]?.values).toEqual({
      shoulderPain: 5,
    });

    // Dashboard 14-day joint safety metric immediately reflects shoulder pain NRS 5
    const updatedJointCard = screen.getByLabelText('14일 관절 안전');
    expect(
      within(updatedJointCard).getByText('어깨 강도 조절 (NRS 5)'),
    ).toBeInTheDocument();

    assertCleanV3Ui(document.body);
  });

  it('5. renders 4-tab bottom navigation on mobile (< 1024px) and 3-column workspace with persistent AI chat sidebar on desktop (>= 1024px)', () => {
    // Mobile (< 1024px)
    mockViewportDesktop(false);
    const { unmount } = render(<App />);

    const mobileNav = screen.getByRole('navigation', { name: '주요 메뉴' });
    expect(within(mobileNav).getAllByRole('button')).toHaveLength(4);
    expect(within(mobileNav).getByRole('button', { name: '오늘' })).toBeInTheDocument();
    expect(within(mobileNav).getByRole('button', { name: '식단' })).toBeInTheDocument();
    expect(
      within(mobileNav).getByRole('button', { name: 'AI 코치' }),
    ).toBeInTheDocument();
    expect(
      within(mobileNav).getByRole('button', { name: '대시보드' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('complementary', { name: '우측 AI 코치 채팅 패널' }),
    ).not.toBeInTheDocument();
    assertCleanV3Ui(document.body);
    unmount();

    // Desktop (>= 1024px)
    mockViewportDesktop(true);
    render(<App />);

    const leftSidebar = screen.getByRole('complementary', {
      name: '데스크톱 사이드바',
    });
    const desktopNav = within(leftSidebar).getByRole('navigation', {
      name: '주요 메뉴',
    });
    expect(
      within(desktopNav).getByRole('button', { name: '오늘 타임라인' }),
    ).toBeInTheDocument();
    expect(
      within(desktopNav).getByRole('button', { name: '식단 시간표' }),
    ).toBeInTheDocument();
    expect(
      within(desktopNav).getByRole('button', { name: '운동 기록' }),
    ).toBeInTheDocument();
    expect(
      within(desktopNav).getByRole('button', { name: '사이클과 신체' }),
    ).toBeInTheDocument();
    expect(
      within(desktopNav).getByRole('button', { name: '허브 관리' }),
    ).toBeInTheDocument();

    const rightChatPanel = screen.getByRole('complementary', {
      name: '우측 AI 코치 채팅 패널',
    });
    expect(
      within(rightChatPanel).getByRole('heading', { name: 'AI 코치 채팅' }),
    ).toBeInTheDocument();
    expect(
      within(rightChatPanel).getByLabelText('AI 코치 메시지 입력'),
    ).toBeInTheDocument();

    assertCleanV3Ui(document.body);
  });
});
