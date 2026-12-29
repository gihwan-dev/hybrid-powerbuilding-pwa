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
import { toast } from 'sonner';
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
  AI_FALLBACK_TIMEOUT_MS,
  AI_POLL_INTERVAL_MS,
  AI_POLL_MAX_ATTEMPTS,
  ChatPanel,
  cancelAiGenerationTask,
  requestGenerateTodayPlans,
  sendCoachChatMessage,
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

  it('H1: tracks manual activeAiRun with hubRunId, polls status until finished, and clears immediately on syncFromHubActiveRun(null)', async () => {
    const manualRun = {
      id: 'run_manual_1',
      trigger: 'manual',
      provider: 'agy' as const,
      status: 'running' as const,
      startedAt: new Date(2026, 11, 29, 9, 59, 58).toISOString(),
      finishedAt: null,
      basedOnSeq: 1,
      producedPlanRevision: null,
      producedCoachRevision: null,
      errorMessage: null,
      summary: null,
    };

    // Direct store transition: running -> null clears hubRunId task immediately
    useAiGenerationStore.getState().syncFromHubActiveRun(manualRun);
    expect(useAiGenerationStore.getState().chat?.active).toBe(true);
    expect(useAiGenerationStore.getState().chat?.hubRunId).toBe('run_manual_1');

    useAiGenerationStore.getState().syncFromHubActiveRun(null);
    expect(useAiGenerationStore.getState().chat).toBeNull();

    // Status polling via syncActiveAiRunFromHub clears when activeAiRun finishes
    let stillRunning = true;
    vi.spyOn(hubLocalClient, 'getStatus').mockImplementation(async () => ({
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
      activeAiRun: stillRunning ? manualRun : null,
      lastAiRun: stillRunning
        ? null
        : { ...manualRun, status: 'succeeded', finishedAt: new Date().toISOString() },
      pendingOutboundCount: 0,
    }));
    vi.spyOn(hubLocalClient, 'getChatMessages').mockResolvedValue({
      messages: [],
    });
    vi.spyOn(hubLocalClient, 'getV3State').mockResolvedValue({
      dailyWorkoutPlans: {},
      dailyMealTimelines: {},
      dietProfile: null,
      a2uiSurfaces: {},
      dynamicFormSchemas: {},
      recentDynamicRecords: [],
      lastPulledSeq: 0,
    });

    await syncActiveAiRunFromHub('http://127.0.0.1:4318');
    expect(useAiGenerationStore.getState().chat?.active).toBe(true);

    stillRunning = false;
    await act(async () => {
      vi.advanceTimersByTime(AI_POLL_INTERVAL_MS);
      await Promise.resolve();
    });
    expect(useAiGenerationStore.getState().chat).toBeNull();
  });

  it('H2: keeps meal/chat polling running after ChatPanel unmounts (mobile tab switch) and clears loading on reply arrival', async () => {
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    let replyReady = false;
    vi.spyOn(hubLocalClient, 'sendChatMessage').mockResolvedValue({
      accepted: true,
      status: 'pending',
      message: {
        messageId: 'hub_meal_msg_1',
        role: 'user',
        text: '남은 식단 재분배해줘',
        createdAt: '2026-12-29T10:00:00.000Z',
        status: 'pending',
      },
    });
    vi.spyOn(hubLocalClient, 'getChatMessages').mockImplementation(async () => ({
      messages: replyReady
        ? [
            {
              messageId: 'hub_meal_msg_1',
              role: 'user',
              text: '남은 식단 재분배해줘',
              createdAt: '2026-12-29T10:00:00.000Z',
              status: 'completed',
            },
            {
              messageId: 'hub_meal_reply_1',
              role: 'assistant',
              text: '저녁 식단을 조정했어요.',
              createdAt: '2026-12-29T10:00:04.000Z',
              inReplyToMessageId: 'hub_meal_msg_1',
            },
          ]
        : [
            {
              messageId: 'hub_meal_msg_1',
              role: 'user',
              text: '남은 식단 재분배해줘',
              createdAt: '2026-12-29T10:00:00.000Z',
              status: 'pending',
            },
          ],
    }));
    vi.spyOn(hubLocalClient, 'getV3State').mockResolvedValue({
      dailyWorkoutPlans: {},
      dailyMealTimelines: {},
      dietProfile: null,
      a2uiSurfaces: {},
      dynamicFormSchemas: {},
      recentDynamicRecords: [],
      lastPulledSeq: 1,
    });

    const { unmount } = render(<ChatPanel variant="page" />);
    await act(async () => {
      await Promise.resolve();
    });

    await sendCoachChatMessage({
      text: '남은 식단 재분배해줘',
      dateISO: SAMPLE_DATE,
      contextHint: 'meal_adjust:slot_1',
    });
    expect(useAiGenerationStore.getState().chat?.active).toBe(true);
    expect(useAiGenerationStore.getState().meal?.active).toBe(true);

    // Unmount ChatPanel (simulates switching mobile tab)
    unmount();

    // Reply arrives on next poll tick -> polling MUST still be active and clear both chat & meal tasks
    replyReady = true;
    await act(async () => {
      vi.advanceTimersByTime(AI_POLL_INTERVAL_MS);
      await Promise.resolve();
    });

    expect(useAiGenerationStore.getState().chat).toBeNull();
    expect(useAiGenerationStore.getState().meal).toBeNull();
  });

  it('H3: marks pending user message as failed on chat poll timeout (190s) so ChatPanel clears loading and shows retry', async () => {
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    vi.spyOn(hubLocalClient, 'sendChatMessage').mockResolvedValue({
      accepted: true,
      status: 'pending',
      message: {
        messageId: 'hub_timeout_msg',
        role: 'user',
        text: '응답 타임아웃 테스트',
        createdAt: '2026-12-29T10:00:00.000Z',
        status: 'pending',
      },
    });
    vi.spyOn(hubLocalClient, 'getChatMessages').mockResolvedValue({
      messages: [
        {
          messageId: 'hub_timeout_msg',
          role: 'user',
          text: '응답 타임아웃 테스트',
          createdAt: '2026-12-29T10:00:00.000Z',
          status: 'pending',
        },
      ],
    });
    vi.spyOn(hubLocalClient, 'getV3State').mockResolvedValue({
      dailyWorkoutPlans: {},
      dailyMealTimelines: {},
      dietProfile: null,
      a2uiSurfaces: {},
      dynamicFormSchemas: {},
      recentDynamicRecords: [],
      lastPulledSeq: 1,
    });

    render(<ChatPanel variant="page" />);
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.change(screen.getByLabelText('AI 코치 메시지 입력'), {
      target: { value: '응답 타임아웃 테스트' },
    });
    fireEvent.click(screen.getByRole('button', { name: '메시지 전송' }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByRole('status')).toBeInTheDocument();

    // Advance past full 190s (96 * 2s)
    await act(async () => {
      vi.advanceTimersByTime(AI_POLL_INTERVAL_MS * (AI_POLL_MAX_ATTEMPTS + 1));
      await Promise.resolve();
    });

    const storedMsg = useWorkoutStore
      .getState()
      .chatMessages.find((m) => m.messageId === 'hub_timeout_msg');
    expect(storedMsg?.status).toBe('failed');
    expect(useAiGenerationStore.getState().chat).toBeNull();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '다시 보내기' }),
    ).toBeInTheDocument();
  });

  it('M1: detects failed generate-today run on first poll tick immediately without waiting 190s', async () => {
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    const toastErrorSpy = vi.spyOn(toast, 'error');
    vi.spyOn(hubLocalClient, 'generateTodayPlans').mockResolvedValue({
      accepted: true,
      status: 'queued',
      dateISO: SAMPLE_DATE,
      scope: 'meal',
    });
    const v3Spy = vi.spyOn(hubLocalClient, 'getV3State').mockResolvedValue({
      dailyWorkoutPlans: {},
      dailyMealTimelines: {},
      dietProfile: null,
      a2uiSurfaces: {},
      dynamicFormSchemas: {},
      recentDynamicRecords: [],
      lastPulledSeq: 1,
    });
    vi.spyOn(hubLocalClient, 'getStatus').mockResolvedValue({
      relayUrl: null,
      relayConnected: false,
      relayState: 'unconfigured',
      relayAuthError: null,
      lastSyncAt: null,
      lastSyncError: null,
      lastPulledSeq: 1,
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
      lastAiRun: {
        id: 'run_meal_failed',
        trigger: `today_plans:meal:${SAMPLE_DATE}`,
        provider: 'agy',
        status: 'failed',
        startedAt: '2026-12-29T10:00:00.000Z',
        finishedAt: '2026-12-29T10:00:01.000Z',
        basedOnSeq: 1,
        producedPlanRevision: null,
        producedCoachRevision: null,
        errorMessage: 'AI CLI 실행에 실패했어요',
        summary: null,
      },
      pendingOutboundCount: 0,
    });

    await requestGenerateTodayPlans('meal', SAMPLE_DATE);
    expect(useAiGenerationStore.getState().meal?.active).toBe(true);

    // First poll tick at 2s detects failed run immediately
    await act(async () => {
      vi.advanceTimersByTime(AI_POLL_INTERVAL_MS);
      await Promise.resolve();
    });

    expect(useAiGenerationStore.getState().meal).toBeNull();
    expect(toastErrorSpy).toHaveBeenCalledWith('AI CLI 실행에 실패했어요');

    const pollsAfterFailure = v3Spy.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(6_000);
      await Promise.resolve();
    });
    expect(v3Spy.mock.calls.length).toBe(pollsAfterFailure);
  });

  it('M2 & L1: supports Relay/offline timeout, cancel button, sync fallback completion, and blocks duplicate quick-prompt submit', async () => {
    render(<App />);

    // 1. Offline/Relay meal generation can be cancelled immediately via loading banner 취소 button
    const mealSection = screen.getByRole('region', {
      name: '오늘의 식단 시간표',
    });
    fireEvent.click(
      within(mealSection).getByRole('button', {
        name: 'AI와 식단 시간표 만들기',
      }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    // Mobile navigates to Coach tab on chat fallback; ChatPanel shows status with 취소 button
    const chatSection = screen.getByRole('region', { name: 'AI 코치 채팅' });
    const chatStatus = within(chatSection).getByRole('status');
    fireEvent.click(within(chatStatus).getByRole('button', { name: '취소' }));
    expect(useAiGenerationStore.getState().chat).toBeNull();
    expect(useAiGenerationStore.getState().meal).toBeNull();

    // 2. Offline/Relay safety timeout clears stuck loading automatically after 190s
    await requestGenerateTodayPlans('workout', SAMPLE_DATE);
    expect(useAiGenerationStore.getState().workout?.active).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(AI_FALLBACK_TIMEOUT_MS + 100);
      await Promise.resolve();
    });
    expect(useAiGenerationStore.getState().workout).toBeNull();

    // 3. Sync completion check in chat fallback: if hubLocalClient.generateTodayPlans fails
    // and hubLocalClient.sendChatMessage returns an immediate assistantMessage, task clears immediately
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });
    vi.spyOn(hubLocalClient, 'generateTodayPlans').mockRejectedValue(
      new Error('temporary'),
    );
    vi.spyOn(hubLocalClient, 'sendChatMessage').mockResolvedValue({
      ok: true,
      message: {
        messageId: 'sync_msg_1',
        role: 'user',
        text: 'prompt',
        createdAt: '2026-12-29T10:05:00.000Z',
        status: 'completed',
      },
      assistantMessage: {
        messageId: 'sync_reply_1',
        role: 'assistant',
        text: '바로 완료했어요.',
        createdAt: '2026-12-29T10:05:01.000Z',
        inReplyToMessageId: 'sync_msg_1',
      },
    });
    await requestGenerateTodayPlans('meal', SAMPLE_DATE);
    expect(useAiGenerationStore.getState().meal).toBeNull();
    expect(useAiGenerationStore.getState().chat).toBeNull();

    // 4. L1: TodayView quick prompt prevents duplicate concurrent submissions
    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: '오늘' }));

    let resolveSend!: (val: {
      ok: boolean;
      message: {
        messageId: string;
        role: 'user';
        text: string;
        createdAt: string;
        status: 'completed';
      };
      assistantMessage: {
        messageId: string;
        role: 'assistant';
        text: string;
        createdAt: string;
        inReplyToMessageId: string;
      };
    }) => void;
    const sendSpy = vi
      .spyOn(hubLocalClient, 'sendChatMessage')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveSend = resolve;
          }),
      );

    const quickInput = screen.getByLabelText('빠른 AI 코치 입력');
    fireEvent.change(quickInput, { target: { value: '오늘 점심 바꿔줘' } });
    const form = quickInput.closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(sendSpy).toHaveBeenCalledTimes(1);

    resolveSend({
      ok: true,
      message: {
        messageId: 'quick_1',
        role: 'user',
        text: '오늘 점심 바꿔줘',
        createdAt: '2026-12-29T10:06:00.000Z',
        status: 'completed',
      },
      assistantMessage: {
        messageId: 'quick_reply_1',
        role: 'assistant',
        text: '점심 메뉴를 변경했어요.',
        createdAt: '2026-12-29T10:06:01.000Z',
        inReplyToMessageId: 'quick_1',
      },
    });
    await act(async () => {
      await Promise.resolve();
    });
  });

  it('R2-H1: desktop views defer multi-column splits to xl (>=1280px) and wrap left columns & TodayView body in OverlayScrollArea', () => {
    mockMatchMedia(true);
    vi.spyOn(hubLocalClient, 'detectLocalHub').mockResolvedValue({
      detected: false,
      baseUrl: null,
    });

    const { container } = render(<App />);
    const sidebar = screen.getByRole('complementary', {
      name: '데스크톱 사이드바',
    });
    const nav = within(sidebar).getByRole('navigation', { name: '주요 메뉴' });

    // TodayView: body wrapped in OverlayScrollArea and 2-col split uses xl:grid-cols-2 (not lg:grid-cols-2)
    let main = container.querySelector('main')!;
    expect(main.querySelector('.overlay-scroll-viewport')).toBeInTheDocument();
    expect(main.innerHTML).toContain('xl:grid-cols-2');
    expect(main.innerHTML).not.toContain('lg:grid-cols-2');

    // DietView: uses xl:grid-cols-12 and wraps left column in OverlayScrollArea
    fireEvent.click(within(nav).getByRole('button', { name: '식단 시간표' }));
    main = container.querySelector('main')!;
    expect(main.innerHTML).toContain('xl:grid-cols-12');
    expect(main.innerHTML).not.toContain('lg:grid-cols-12');
    expect(
      main.querySelectorAll('.overlay-scroll-viewport').length,
    ).toBeGreaterThanOrEqual(2);

    // DashboardView: uses xl:grid-cols-12 and wraps both left & right columns in OverlayScrollArea
    fireEvent.click(within(nav).getByRole('button', { name: '사이클과 신체' }));
    main = container.querySelector('main')!;
    expect(main.innerHTML).toContain('xl:grid-cols-12');
    expect(main.innerHTML).not.toContain('lg:grid-cols-12');
    expect(
      main.querySelectorAll('.overlay-scroll-viewport').length,
    ).toBeGreaterThanOrEqual(3);
  });

  it('R2-M1: disables ChatPanel chips/send while waiting and times out consecutive pending messages independently via per-messageId map', async () => {
    const { unmount } = render(<ChatPanel variant="page" />);

    fireEvent.click(
      screen.getByRole('button', { name: '오늘 운동 새로 짜줘' }),
    );
    await act(async () => {
      await Promise.resolve();
    });

    // Quick chips and send button disabled while waiting
    expect(
      screen.getByRole('button', { name: '오늘 운동 새로 짜줘' }),
    ).toBeDisabled();
    fireEvent.change(screen.getByLabelText('AI 코치 메시지 입력'), {
      target: { value: '추가 질문' },
    });
    expect(
      screen.getByRole('button', { name: '메시지 전송' }),
    ).toBeDisabled();
    unmount();

    // Even if two consecutive messages are dispatched programmatically, each keeps its own timeout
    const msg1 = await sendCoachChatMessage({
      text: '첫 번째 메시지',
      dateISO: SAMPLE_DATE,
    });
    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });
    const msg2 = await sendCoachChatMessage({
      text: '두 번째 메시지',
      dateISO: SAMPLE_DATE,
    });
    expect(msg1).not.toBeNull();
    expect(msg2).not.toBeNull();

    // Advance so msg1 hits 190s timeout first, then 5s later msg2 hits 190s timeout
    await act(async () => {
      vi.advanceTimersByTime(AI_FALLBACK_TIMEOUT_MS - 4_000);
      await Promise.resolve();
    });
    expect(
      useWorkoutStore
        .getState()
        .chatMessages.find((m) => m.messageId === msg1!.messageId)?.status,
    ).toBe('failed');
    expect(
      useWorkoutStore
        .getState()
        .chatMessages.find((m) => m.messageId === msg2!.messageId)?.status,
    ).toBe('pending');

    await act(async () => {
      vi.advanceTimersByTime(5_000);
      await Promise.resolve();
    });
    expect(
      useWorkoutStore
        .getState()
        .chatMessages.find((m) => m.messageId === msg2!.messageId)?.status,
    ).toBe('failed');
    expect(useAiGenerationStore.getState().chat).toBeNull();
  });

  it('R2-M2: ignores stale previous failed lastAiRun ID when retrying within 5 seconds and only stops on a new failed run ID', async () => {
    const staleFailedRun = {
      id: 'run_old_failed',
      trigger: `today_plans:meal:${SAMPLE_DATE}`,
      provider: 'agy' as const,
      status: 'failed' as const,
      startedAt: '2026-12-29T09:59:58.000Z',
      finishedAt: '2026-12-29T09:59:59.000Z',
      basedOnSeq: 1,
      producedPlanRevision: null,
      producedCoachRevision: null,
      errorMessage: '이전 실패',
      summary: null,
    };

    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });
    useHubDetectionStore.getState().setCachedStatus({
      relayUrl: null,
      relayConnected: false,
      relayState: 'unconfigured',
      relayAuthError: null,
      lastSyncAt: null,
      lastSyncError: null,
      lastPulledSeq: 1,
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
      lastAiRun: staleFailedRun,
      pendingOutboundCount: 0,
    });

    let currentLastRun = staleFailedRun;
    vi.spyOn(hubLocalClient, 'generateTodayPlans').mockResolvedValue({
      accepted: true,
      status: 'queued',
      dateISO: SAMPLE_DATE,
      scope: 'meal',
    });
    vi.spyOn(hubLocalClient, 'getV3State').mockResolvedValue({
      dailyWorkoutPlans: {},
      dailyMealTimelines: {},
      dietProfile: null,
      a2uiSurfaces: {},
      dynamicFormSchemas: {},
      recentDynamicRecords: [],
      lastPulledSeq: 1,
    });
    vi.spyOn(hubLocalClient, 'getStatus').mockImplementation(async () => ({
      relayUrl: null,
      relayConnected: false,
      relayState: 'unconfigured',
      relayAuthError: null,
      lastSyncAt: null,
      lastSyncError: null,
      lastPulledSeq: 1,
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
      lastAiRun: currentLastRun,
      pendingOutboundCount: 0,
    }));

    await requestGenerateTodayPlans('meal', SAMPLE_DATE);

    // Tick 1: Hub still reports stale run_old_failed (within 5s window) -> must KEEP waiting!
    await act(async () => {
      vi.advanceTimersByTime(AI_POLL_INTERVAL_MS);
      await Promise.resolve();
    });
    expect(useAiGenerationStore.getState().meal?.active).toBe(true);

    // Tick 2: Hub reports a NEW failed run ID -> stops immediately
    currentLastRun = {
      ...staleFailedRun,
      id: 'run_new_failed',
      startedAt: '2026-12-29T10:00:00.000Z',
      finishedAt: '2026-12-29T10:00:03.000Z',
      errorMessage: '새 시도 실패',
    };
    await act(async () => {
      vi.advanceTimersByTime(AI_POLL_INTERVAL_MS);
      await Promise.resolve();
    });
    expect(useAiGenerationStore.getState().meal).toBeNull();
  });

  it('R2-L2: stops active hub generate poller immediately when store receives plan externally', async () => {
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    vi.spyOn(hubLocalClient, 'generateTodayPlans').mockResolvedValue({
      accepted: true,
      status: 'queued',
      dateISO: SAMPLE_DATE,
      scope: 'workout',
    });
    const v3Spy = vi.spyOn(hubLocalClient, 'getV3State').mockResolvedValue({
      dailyWorkoutPlans: {},
      dailyMealTimelines: {},
      dietProfile: null,
      a2uiSurfaces: {},
      dynamicFormSchemas: {},
      recentDynamicRecords: [],
      lastPulledSeq: 1,
    });
    vi.spyOn(hubLocalClient, 'getStatus').mockResolvedValue({
      relayUrl: null,
      relayConnected: false,
      relayState: 'unconfigured',
      relayAuthError: null,
      lastSyncAt: null,
      lastSyncError: null,
      lastPulledSeq: 1,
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

    await requestGenerateTodayPlans('workout', SAMPLE_DATE);
    expect(useAiGenerationStore.getState().workout?.active).toBe(true);

    // External update delivers the workout plan into store before polling ticks
    act(() => {
      useWorkoutStore.getState().upsertDailyWorkoutPlan(GENERATED_WORKOUT_PLAN);
    });

    expect(useAiGenerationStore.getState().workout).toBeNull();

    // Advancing timers must trigger ZERO background /api/v3/state polls
    await act(async () => {
      vi.advanceTimersByTime(6_000);
      await Promise.resolve();
    });
    expect(v3Spy).not.toHaveBeenCalled();
  });

  it('R3-H1: HubView manual AI run continues app-level status polling after tab switch and clears ChatPanel loading on completion', async () => {
    mockMatchMedia(true);
    const manualRun = {
      id: 'run_hub_manual_tabswitch',
      trigger: 'manual',
      provider: 'agy' as const,
      status: 'running' as const,
      startedAt: '2026-12-29T10:00:00.000Z',
      finishedAt: null,
      basedOnSeq: 1,
      producedPlanRevision: null,
      producedCoachRevision: null,
      errorMessage: null,
      summary: null,
    };

    let runActive = false;
    vi.spyOn(hubLocalClient, 'detectLocalHub').mockResolvedValue({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });
    vi.spyOn(hubLocalClient, 'getStatus').mockImplementation(async () => ({
      relayUrl: 'https://relay.example.workers.dev',
      relayConnected: true,
      relayState: 'connected',
      relayAuthError: null,
      lastSyncAt: '2026-12-29T10:00:00.000Z',
      lastSyncError: null,
      lastPulledSeq: 1,
      hubDeviceId: 'hub-1',
      aiConfig: {
        provider: 'agy',
        model: null,
        customCommand: null,
        autoAiEnabled: true,
        debounceMs: 15000,
      },
      availableProviders: [],
      activeAiRun: runActive ? manualRun : null,
      lastAiRun: runActive
        ? null
        : { ...manualRun, status: 'succeeded', finishedAt: '2026-12-29T10:00:04.000Z' },
      pendingOutboundCount: 0,
    }));
    vi.spyOn(hubLocalClient, 'getAiConfig').mockResolvedValue({
      config: {
        provider: 'agy',
        model: null,
        customCommand: null,
        autoAiEnabled: true,
        debounceMs: 15000,
      },
      availableProviders: [],
    });
    vi.spyOn(hubLocalClient, 'listAiRuns').mockResolvedValue({ runs: [] });
    vi.spyOn(hubLocalClient, 'listDevices').mockResolvedValue({ devices: [] });
    vi.spyOn(hubLocalClient, 'getChatMessages').mockResolvedValue({
      messages: [],
    });
    vi.spyOn(hubLocalClient, 'getV3State').mockResolvedValue({
      dailyWorkoutPlans: {},
      dailyMealTimelines: {},
      dietProfile: null,
      a2uiSurfaces: {},
      dynamicFormSchemas: {},
      recentDynamicRecords: [],
      lastPulledSeq: 1,
    });
    vi.spyOn(hubLocalClient, 'triggerAiRun').mockImplementation(async () => {
      runActive = true;
      return { accepted: true, ok: true, activeAiRun: manualRun };
    });

    render(<App />);
    await act(async () => {
      await Promise.resolve();
    });

    const sidebar = screen.getByRole('complementary', {
      name: '데스크톱 사이드바',
    });
    const nav = within(sidebar).getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: '허브 관리' }));
    await act(async () => {
      await Promise.resolve();
    });

    // Trigger manual AI coaching run from HubView
    fireEvent.click(
      screen.getByRole('button', { name: 'AI 코칭 지금 실행' }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(useAiGenerationStore.getState().chat?.active).toBe(true);

    // Immediately switch back to Today tab (unmounts HubView!)
    fireEvent.click(within(nav).getByRole('button', { name: '오늘 타임라인' }));

    // Hub finishes run -> app-level status poller MUST clear chat loading
    runActive = false;
    await act(async () => {
      vi.advanceTimersByTime(AI_POLL_INTERVAL_MS);
      await Promise.resolve();
    });
    expect(useAiGenerationStore.getState().chat).toBeNull();
  });

  it('R3-M1 & R3-M2: mobile ChatPanel uses non-fixed flex footer with viewport.scrollTo, and desktop TodayView uses xl:h-full', async () => {
    // 1. Mobile ChatPanel footer is shrink-0 (not fixed) and auto-scrolls viewport via scrollTo
    const { container: chatContainer, unmount } = render(
      <ChatPanel variant="page" />,
    );
    const viewport = chatContainer.querySelector(
      '.overlay-scroll-viewport',
    ) as HTMLDivElement;
    expect(viewport).toBeInTheDocument();

    const scrollToSpy = vi.fn();
    Object.defineProperty(viewport, 'scrollTo', {
      configurable: true,
      value: scrollToSpy,
    });
    Object.defineProperty(viewport, 'scrollHeight', {
      configurable: true,
      value: 920,
    });

    const inputForm = screen.getByLabelText('AI 코치 메시지 입력').closest('form')!;
    const footerWrapper = inputForm.parentElement!;
    expect(footerWrapper.className).toContain('shrink-0');
    expect(footerWrapper.className).not.toContain('fixed');

    fireEvent.change(screen.getByLabelText('AI 코치 메시지 입력'), {
      target: { value: '모바일 자동 스크롤 테스트' },
    });
    fireEvent.click(screen.getByRole('button', { name: '메시지 전송' }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(scrollToSpy).toHaveBeenCalledWith({
      top: 920,
      behavior: 'smooth',
    });
    unmount();

    // 2. Desktop TodayView outer OverlayScrollArea content carries xl:h-full
    mockMatchMedia(true);
    vi.spyOn(hubLocalClient, 'detectLocalHub').mockResolvedValue({
      detected: false,
      baseUrl: null,
    });
    const { container: appContainer } = render(<App />);
    const main = appContainer.querySelector('main')!;
    expect(main.innerHTML).toContain('xl:h-full');
  });

  it('R3-L1: cancelling while hub POST is in-flight prevents late response from restarting polling or showing toast', async () => {
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    let resolveGenerate!: (val: {
      accepted: boolean;
      status: 'queued';
      dateISO: string;
      scope: 'meal';
    }) => void;
    vi.spyOn(hubLocalClient, 'generateTodayPlans').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveGenerate = resolve;
        }),
    );

    let resolveSendChat!: (val: {
      accepted: boolean;
      status: 'pending';
      message: {
        messageId: string;
        role: 'user';
        text: string;
        createdAt: string;
        status: 'pending';
      };
    }) => void;
    vi.spyOn(hubLocalClient, 'sendChatMessage').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSendChat = resolve;
        }),
    );

    const v3Spy = vi.spyOn(hubLocalClient, 'getV3State').mockResolvedValue({
      dailyWorkoutPlans: {},
      dailyMealTimelines: {},
      dietProfile: null,
      a2uiSurfaces: {},
      dynamicFormSchemas: {},
      recentDynamicRecords: [],
      lastPulledSeq: 1,
    });
    const chatPollSpy = vi
      .spyOn(hubLocalClient, 'getChatMessages')
      .mockResolvedValue({ messages: [] });
    const toastSuccessSpy = vi.spyOn(toast, 'success');

    // 1. Start generateTodayPlans, cancel while POST is still in-flight, then resolve POST
    const genPromise = requestGenerateTodayPlans('meal', SAMPLE_DATE);
    expect(useAiGenerationStore.getState().meal?.active).toBe(true);

    cancelAiGenerationTask('meal');
    expect(useAiGenerationStore.getState().meal).toBeNull();

    resolveGenerate({
      accepted: true,
      status: 'queued',
      dateISO: SAMPLE_DATE,
      scope: 'meal',
    });
    const genRes = await genPromise;
    expect(genRes.ok).toBe(false);
    expect(useAiGenerationStore.getState().meal).toBeNull();
    expect(toastSuccessSpy).not.toHaveBeenCalled();

    // 2. Start sendCoachChatMessage, cancel while POST is still in-flight, then resolve POST
    const chatPromise = sendCoachChatMessage({
      text: '취소 경합 테스트',
      dateISO: SAMPLE_DATE,
    });
    expect(useAiGenerationStore.getState().chat?.active).toBe(true);

    cancelAiGenerationTask('chat');
    expect(useAiGenerationStore.getState().chat).toBeNull();

    resolveSendChat({
      accepted: true,
      status: 'pending',
      message: {
        messageId: 'late_msg_1',
        role: 'user',
        text: '취소 경합 테스트',
        createdAt: '2026-12-29T10:10:00.000Z',
        status: 'pending',
      },
    });
    const chatRes = await chatPromise;
    expect(chatRes).toBeNull();
    expect(useAiGenerationStore.getState().chat).toBeNull();

    // Advance timers -> neither poller should have been restarted
    await act(async () => {
      vi.advanceTimersByTime(6_000);
      await Promise.resolve();
    });
    expect(v3Spy).not.toHaveBeenCalled();
    expect(chatPollSpy).not.toHaveBeenCalled();
  });
});
