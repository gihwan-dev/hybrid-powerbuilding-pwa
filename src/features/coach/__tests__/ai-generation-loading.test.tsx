import type {
  DailyMealTimeline,
  DailyWorkoutPlan,
} from '@liftlog/sync-protocol';
import '@testing-library/jest-dom/vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { useToastStore } from '../../../components/ui';
import { clearGitHubSyncConfig } from '../../../services/github-sync-storage';
import {
  hubLocalClient,
  useHubDetectionStore,
} from '../../../services/hub-local-client';
import { relaySyncManager } from '../../../services/relay-sync-manager';
import { useWorkoutStore } from '../../../store/workout-store';
import {
  ChatPanel,
  stopAllHubPolling,
  syncActiveAiRunFromHub,
  useAiGenerationStore,
} from '../index';

const SAMPLE_DATE = '2026-12-29';

const GENERATED_WORKOUT_PLAN: DailyWorkoutPlan = {
  dateISO: SAMPLE_DATE,
  revision: 1,
  title: '상체 당기기 집중 루틴',
  focusSummary: '등과 후면 어깨 중심 루틴이에요',
  estimatedMinutes: 45,
  safetyBadges: ['어깨 보호 적용'],
  generatedBy: 'ai',
  generatedAt: '2026-12-29T10:00:05.000Z',
  reason: '최근 상체 회복 상태를 반영했어요',
  exercises: [
    {
      exerciseId: 'lat_pulldown',
      name: '랫 풀다운',
      muscleGroup: 'back',
      sets: 3,
      repsRange: '10~12회',
      targetRir: 2,
      suggestedWeightKg: 55,
      restSeconds: 75,
      alternatives: [],
    },
  ],
};

const GENERATED_MEAL_TIMELINE: DailyMealTimeline = {
  dateISO: SAMPLE_DATE,
  revision: 1,
  targetCalories: 2100,
  targetCarbsG: 220,
  targetProteinG: 150,
  targetFatG: 60,
  updatedAt: '2026-12-29T10:00:05.000Z',
  slots: [
    {
      slotId: 'slot_ai_lunch',
      timeHHMM: '12:30',
      label: '점심',
      status: 'upcoming',
      items: [
        {
          name: '닭가슴살 현미밥',
          amountText: '1인분',
          calories: 620,
          carbsG: 70,
          proteinG: 48,
          fatG: 12,
        },
      ],
    },
  ],
};

function mockMatchMedia(desktop: boolean) {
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

describe('Immediate AI generation loading UI and progress state', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 29, 10, 0, 0));
    mockMatchMedia(false);
    stopAllHubPolling();
    useAiGenerationStore.getState().reset();
    relaySyncManager.disconnect();
    clearGitHubSyncConfig();
    useHubDetectionStore.getState().reset();
    useToastStore.getState().dismiss();
    useWorkoutStore.getState().resetToLiveCleanState();
  });

  afterEach(() => {
    cleanup();
    stopAllHubPolling();
    useAiGenerationStore.getState().reset();
    relaySyncManager.disconnect();
    clearGitHubSyncConfig();
    useHubDetectionStore.getState().reset();
    useToastStore.getState().dismiss();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps spinner, elapsed seconds, and skeleton active in TodayView from 0ms across 202 Accepted until meal and workout arrive', async () => {
    vi.spyOn(hubLocalClient, 'detectLocalHub').mockResolvedValue({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });
    vi.spyOn(hubLocalClient, 'getStatus').mockResolvedValue({
      relayUrl: null,
      relayConnected: false,
      relayState: 'unconfigured',
      relayAuthError: null,
      lastSyncAt: null,
      lastSyncError: null,
      lastPulledSeq: 0,
      hubDeviceId: 'hub-1',
      aiConfig: {
        provider: 'agy',
        model: null,
        customCommand: null,
        autoAiEnabled: true,
        debounceMs: 15000,
      },
      availableProviders: [],
      activeAiRun: null,
      lastAiRun: null,
      pendingOutboundCount: 0,
    });
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    let mealReady = false;
    let workoutReady = false;

    vi.spyOn(hubLocalClient, 'generateTodayPlans').mockImplementation(
      async (_baseUrl, params) => ({
        accepted: true,
        status: 'queued',
        dateISO: params?.dateISO ?? SAMPLE_DATE,
        scope: params?.scope ?? 'both',
      }),
    );

    vi.spyOn(hubLocalClient, 'getV3State').mockImplementation(async () => {
      const dailyWorkoutPlans: Record<string, DailyWorkoutPlan> = workoutReady
        ? { [SAMPLE_DATE]: GENERATED_WORKOUT_PLAN }
        : {};
      const dailyMealTimelines: Record<string, DailyMealTimeline> = mealReady
        ? { [SAMPLE_DATE]: GENERATED_MEAL_TIMELINE }
        : {};
      return {
        dailyWorkoutPlans,
        dailyMealTimelines,
        dietProfile: null,
        a2uiSurfaces: {},
        dynamicFormSchemas: {},
        recentDynamicRecords: [],
        lastPulledSeq: mealReady || workoutReady ? 5 : 1,
      };
    });

    render(<App />);

    // 1. Click "AI와 식단 시간표 만들기" -> immediately shows loading state at 0ms
    const mealSection = screen.getByRole('region', {
      name: '오늘의 식단 시간표',
    });
    fireEvent.click(
      within(mealSection).getByRole('button', {
        name: 'AI와 식단 시간표 만들기',
      }),
    );

    expect(
      within(mealSection).getByRole('status'),
    ).toHaveTextContent('AI가 식단 시간표를 만들고 있어요 (0초)');
    expect(
      mealSection.querySelector('.animate-pulse'),
    ).toBeInTheDocument();
    expect(
      within(mealSection).getByRole('button', {
        name: /AI가 식단 시간표를 만들고 있어요/,
      }),
    ).toBeDisabled();

    // 2. Also click "AI로 오늘 운동 생성" independently -> both stay active simultaneously
    const workoutSection = screen.getByRole('region', {
      name: '오늘의 AI 운동',
    });
    fireEvent.click(
      within(workoutSection).getByRole('button', {
        name: 'AI로 오늘 운동 생성',
      }),
    );

    expect(
      within(workoutSection).getByRole('status'),
    ).toHaveTextContent('AI가 오늘 운동을 만들고 있어요 (0초)');
    expect(
      workoutSection.querySelector('.animate-pulse'),
    ).toBeInTheDocument();
    expect(
      within(workoutSection).getByRole('button', {
        name: /AI가 오늘 운동을 만들고 있어요/,
      }),
    ).toBeDisabled();

    // 3. Advance 3 seconds while 202 Accepted polling still has no result -> elapsed seconds advance and loading persists
    await act(async () => {
      vi.advanceTimersByTime(3_000);
      await Promise.resolve();
    });
    expect(within(mealSection).getByRole('status')).toHaveTextContent('(3초)');
    expect(within(workoutSection).getByRole('status')).toHaveTextContent(
      '(3초)',
    );

    // 4. Meal timeline arrives first -> meal loading clears and slots display, workout loading stays active
    mealReady = true;
    await act(async () => {
      vi.advanceTimersByTime(2_000);
      await Promise.resolve();
    });
    expect(within(mealSection).queryByRole('status')).not.toBeInTheDocument();
    expect(within(mealSection).getByText('12:30 점심')).toBeInTheDocument();
    expect(within(workoutSection).getByRole('status')).toBeInTheDocument();

    // 5. Workout plan arrives -> workout loading clears and routine displays
    workoutReady = true;
    await act(async () => {
      vi.advanceTimersByTime(2_000);
      await Promise.resolve();
    });
    expect(
      within(workoutSection).queryByRole('status'),
    ).not.toBeInTheDocument();
    expect(
      within(workoutSection).getByText('상체 당기기 집중 루틴'),
    ).toBeInTheDocument();
  });

  it('shows typing indicator with elapsed seconds in ChatPanel and clears when assistant reply arrives via Relay/store', async () => {
    render(<ChatPanel variant="page" />);

    fireEvent.change(screen.getByLabelText('AI 코치 메시지 입력'), {
      target: { value: '오늘 저녁 단백질 보충 추천해줘' },
    });
    fireEvent.click(screen.getByRole('button', { name: '메시지 전송' }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByRole('status')).toHaveTextContent(
      'AI 코치가 계획을 구성하고 있어요 (0초)',
    );

    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });
    expect(screen.getByRole('status')).toHaveTextContent('(2초)');

    const pendingMsg = useWorkoutStore.getState().chatMessages[0]!;
    act(() => {
      useWorkoutStore.getState().appendChatMessage({
        messageId: 'reply_1',
        role: 'assistant',
        text: '닭가슴살 150g과 현미밥을 추천해요.',
        createdAt: '2026-12-29T10:00:05.000Z',
        inReplyToMessageId: pendingMsg.messageId,
      });
    });

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(
      screen.getByText('닭가슴살 150g과 현미밥을 추천해요.'),
    ).toBeInTheDocument();
  });

  it('reflects hub activeAiRun on initial status sync and renders desktop h-full bento layouts cleanly', async () => {
    vi.spyOn(hubLocalClient, 'getStatus').mockResolvedValue({
      relayUrl: null,
      relayConnected: false,
      relayState: 'unconfigured',
      relayAuthError: null,
      lastSyncAt: null,
      lastSyncError: null,
      lastPulledSeq: 0,
      hubDeviceId: 'hub-1',
      aiConfig: {
        provider: 'agy',
        model: null,
        customCommand: null,
        autoAiEnabled: true,
        debounceMs: 15000,
      },
      availableProviders: [],
      activeAiRun: {
        id: 'run_meal_active',
        trigger: `today_plans:meal:${SAMPLE_DATE}`,
        provider: 'agy',
        status: 'running',
        startedAt: new Date(2026, 11, 29, 9, 59, 55).toISOString(),
        finishedAt: null,
        basedOnSeq: 1,
        producedPlanRevision: null,
        producedCoachRevision: null,
        errorMessage: null,
        summary: null,
      },
      lastAiRun: null,
      pendingOutboundCount: 0,
    });

    await syncActiveAiRunFromHub('http://127.0.0.1:4318');
    expect(useAiGenerationStore.getState().meal?.active).toBe(true);
    stopAllHubPolling();

    // Verify desktop views mount cleanly with h-full flex layout and overlay scrollbars
    mockMatchMedia(true);
    vi.spyOn(hubLocalClient, 'detectLocalHub').mockResolvedValue({
      detected: false,
      baseUrl: null,
    });
    const { container } = render(<App />);

    const sidebar = screen.getByRole('complementary', {
      name: '데스크톱 사이드바',
    });
    expect(sidebar.querySelector('.overlay-scroll-viewport')).toBeInTheDocument();

    const nav = within(sidebar).getByRole('navigation', { name: '주요 메뉴' });
    for (const tabLabel of [
      '오늘 타임라인',
      '식단 시간표',
      '운동 기록',
      '사이클과 신체',
      '허브 관리',
    ]) {
      fireEvent.click(within(nav).getByRole('button', { name: tabLabel }));
      const main = container.querySelector('main');
      expect(main).toBeInTheDocument();
      expect(main?.className).toContain('lg:h-full');
    }
  });
});
