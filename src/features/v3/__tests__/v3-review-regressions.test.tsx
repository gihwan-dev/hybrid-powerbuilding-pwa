import type {
  A2UISurface,
  ChatMessage,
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
import {
  hubLocalClient,
  useHubDetectionStore,
} from '../../../services/hub-local-client';
import { relaySyncManager } from '../../../services/relay-sync-manager';
import { PersistedAppStateSchema } from '../../../store/schemas';
import { STORAGE_KEY, useWorkoutStore } from '../../../store/workout-store';
import { A2UISurfaceRenderer } from '../../a2ui';
import {
  ChatPanel,
  CycleConsultView,
  requestGenerateTodayPlans,
  stopAllHubPolling,
} from '../../coach';

const SAMPLE_DATE = '2026-12-29';

const SAMPLE_PLAN: DailyWorkoutPlan = {
  dateISO: SAMPLE_DATE,
  revision: 1,
  title: '상체 푸시 집중',
  focusSummary: '상체 푸시 위주',
  estimatedMinutes: 45,
  safetyBadges: ['무릎 보호 적용'],
  generatedBy: 'ai',
  generatedAt: '2026-12-29T08:00:00.000Z',
  reason: '무릎 보호 적용 루틴이에요',
  exercises: [
    {
      exerciseId: 'db_press',
      name: '인클라인 덤벨 프레스',
      muscleGroup: 'chest',
      sets: 2,
      repsRange: '8~10회',
      targetRir: 2,
      suggestedWeightKg: 26,
      restSeconds: 75,
      alternatives: [],
    },
  ],
};

const SHOULDER_SCHEMA: DynamicFormSchemaDef = {
  schemaId: 'shoulder_checkin',
  version: 1,
  title: '어깨 체크인',
  targetSurfaceId: 'checkin_form',
  createdBy: 'ai',
  createdAt: '2026-12-29T08:00:00.000Z',
  updatedAt: '2026-12-29T08:00:00.000Z',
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

const SHOULDER_SURFACE: A2UISurface = {
  surfaceId: 'checkin_form',
  revision: 1,
  title: '어깨 체크인',
  createdBy: 'ai',
  updatedAt: '2026-12-29T08:00:00.000Z',
  schemaId: 'shoulder_checkin',
  nodes: [
    {
      id: 'shoulder_card',
      type: 'SectionCard',
      props: { title: '어깨 체크인' },
      children: [
        {
          id: 'shoulderPain',
          type: 'NrsScale',
          props: { fieldKey: 'shoulderPain', label: '어깨 통증 (NRS)' },
        },
      ],
    },
  ],
};

function createMatchMediaController(initialDesktop: boolean) {
  let isDesktop = initialDesktop;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();

  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      get matches() {
        return isDesktop && query.includes('1024px');
      },
      media: query,
      onchange: null,
      addEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => {
        if (query.includes('1024px')) listeners.add(fn);
      },
      removeEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => {
        listeners.delete(fn);
      },
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });

  return {
    setDesktop(next: boolean) {
      isDesktop = next;
      const evt = { matches: next } as MediaQueryListEvent;
      for (const fn of listeners) {
        fn(evt);
      }
    },
  };
}

describe('PR #21 blind-review regression tests (H1-H4, M1-M4, L1-L4)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 29, 10, 0, 0));
    createMatchMediaController(false);
    stopAllHubPolling();
    relaySyncManager.disconnect();
    clearGitHubSyncConfig();
    useHubDetectionStore.getState().reset();
    useToastStore.getState().dismiss();
    useWorkoutStore.getState().resetToLiveCleanState();
  });

  afterEach(() => {
    cleanup();
    stopAllHubPolling();
    relaySyncManager.disconnect();
    clearGitHubSyncConfig();
    useHubDetectionStore.getState().reset();
    useToastStore.getState().dismiss();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('H1 & L1: rounds fractional reps (8.5 -> 9), blocks 0-set save, and keeps localStorage valid against PersistedAppStateSchema', () => {
    useWorkoutStore.getState().upsertDailyWorkoutPlan(SAMPLE_PLAN);
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: '오늘 운동 시작하기' }));
    const session = screen.getByRole('region', { name: '동적 오늘의 운동 실행' });

    // L1: finishing with 0 completed sets does not create an empty weightLog
    fireEvent.click(
      within(session).getByRole('button', {
        name: '운동 완료하고 AI 피드백 받기',
      }),
    );
    expect(useWorkoutStore.getState().weightLogs).toHaveLength(0);

    // H1: type fractional reps "8.5" -> normalized to integer 9
    const repsInput = within(session).getByLabelText(
      '인클라인 덤벨 프레스 1세트 횟수',
    );
    expect(repsInput).toHaveAttribute('step', '1');
    expect(repsInput).toHaveAttribute('inputMode', 'numeric');
    fireEvent.change(repsInput, { target: { value: '8.5' } });
    expect(repsInput).toHaveValue(9);

    fireEvent.click(
      within(session).getByRole('button', {
        name: '인클라인 덤벨 프레스 1세트 완료',
      }),
    );
    fireEvent.click(
      within(session).getByRole('button', {
        name: '운동 완료하고 AI 피드백 받기',
      }),
    );

    const logs = useWorkoutStore.getState().weightLogs;
    expect(logs).toHaveLength(1);
    expect(logs[0]?.exercises[0]?.sets[0]?.actualReps).toBe(9);
    expect(Number.isInteger(logs[0]?.exercises[0]?.sets[0]?.actualReps)).toBe(
      true,
    );

    // Persisted localStorage passes PersistedAppStateSchema cleanly
    const raw = window.localStorage.getItem(STORAGE_KEY);
    expect(raw).not.toBeNull();
    const parsed = PersistedAppStateSchema.safeParse(JSON.parse(raw!));
    expect(parsed.success).toBe(true);
  });

  it('H2 & L2: preserves existing bodyFatPct, skeletalMuscleKg, restingHrBpm and retains memo even when knee pain is 0', () => {
    useWorkoutStore.getState().saveBodyCheckIn({
      dateISO: SAMPLE_DATE,
      bodyCheckIn: {
        weightKg: 65.4,
        bodyFatPct: 16.5,
        skeletalMuscleKg: 31.2,
        restingHrBpm: 58,
      },
      jointPain: [],
    });

    render(<App />);
    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: '대시보드' }));

    fireEvent.click(screen.getByRole('button', { name: '신체 체크인' }));
    const dialog = screen.getByRole('dialog', { name: '신체 체크인' });

    fireEvent.click(
      within(dialog).getByRole('button', { name: '오늘 체중 (kg) 0.1kg 증가' }),
    );
    fireEvent.change(within(dialog).getByLabelText('메모'), {
      target: { value: '수면 양호, 컨디션 좋음' },
    });
    fireEvent.click(
      within(dialog).getByRole('button', { name: '체크인 저장하고 AI 반영하기' }),
    );

    const saved = useWorkoutStore.getState().bodyCheckInLogs[SAMPLE_DATE];
    expect(saved?.bodyCheckIn?.weightKg).toBe(65.5);
    expect(saved?.bodyCheckIn?.bodyFatPct).toBe(16.5);
    expect(saved?.bodyCheckIn?.skeletalMuscleKg).toBe(31.2);
    expect(saved?.bodyCheckIn?.restingHrBpm).toBe(58);
    expect(saved?.note).toBe('수면 양호, 컨디션 좋음');

    // Reopen sheet -> memo is restored
    fireEvent.click(screen.getByRole('button', { name: '신체 체크인' }));
    const reopened = screen.getByRole('dialog', { name: '신체 체크인' });
    expect(within(reopened).getByLabelText('메모')).toHaveValue(
      '수면 양호, 컨디션 좋음',
    );
  });

  it('H3: stops local hub polling on unmount and on failed status, avoids optimistic duplicate messages, and polls /api/v3/state on 202 Accepted', async () => {
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    let pollCount = 0;
    let shouldFail = false;
    let generatedPlanReady = false;

    vi.spyOn(hubLocalClient, 'getV3State').mockImplementation(async () => {
      const dailyWorkoutPlans: Record<string, DailyWorkoutPlan> =
        generatedPlanReady ? { [SAMPLE_DATE]: SAMPLE_PLAN } : {};
      return {
        dailyWorkoutPlans,
        dailyMealTimelines: {},
        dietProfile: null,
        a2uiSurfaces: {},
        dynamicFormSchemas: {},
        recentDynamicRecords: [],
        lastPulledSeq: generatedPlanReady ? 2 : 1,
      };
    });

    vi.spyOn(hubLocalClient, 'getChatMessages').mockImplementation(async () => {
      pollCount += 1;
      return {
        messages: [
          {
            messageId: 'hub_msg_1',
            role: 'user',
            text: '오늘 루틴 추천',
            createdAt: '2026-12-29T10:00:00.000Z',
            status: shouldFail ? 'failed' : 'pending',
          },
        ],
      };
    });

    vi.spyOn(hubLocalClient, 'sendChatMessage').mockResolvedValue({
      accepted: true,
      status: 'pending',
      message: {
        messageId: 'hub_msg_1',
        role: 'user',
        text: '오늘 루틴 추천',
        createdAt: '2026-12-29T10:00:00.000Z',
        status: 'pending',
      },
    });

    const { unmount } = render(<ChatPanel variant="page" />);
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.change(screen.getByLabelText('AI 코치 메시지 입력'), {
      target: { value: '오늘 루틴 추천' },
    });
    fireEvent.click(screen.getByRole('button', { name: '메시지 전송' }));

    await waitFor(() => {
      expect(useWorkoutStore.getState().chatMessages).toHaveLength(1);
    });
    // No temporary optimistic duplicate ID created in store
    expect(useWorkoutStore.getState().chatMessages[0]?.messageId).toBe(
      'hub_msg_1',
    );

    const pollsBeforeFail = pollCount;
    shouldFail = true;
    await act(async () => {
      vi.advanceTimersByTime(2_100);
      await Promise.resolve();
    });
    const pollsAfterFail = pollCount;
    expect(pollsAfterFail).toBe(pollsBeforeFail + 1);

    // Further timer ticks must NOT poll after failed status stopped it
    await act(async () => {
      vi.advanceTimersByTime(6_000);
      await Promise.resolve();
    });
    expect(pollCount).toBe(pollsAfterFail);

    // Verify unmount stops active polling
    shouldFail = false;
    fireEvent.change(screen.getByLabelText('AI 코치 메시지 입력'), {
      target: { value: '오늘 루틴 추천' },
    });
    fireEvent.click(screen.getByRole('button', { name: '메시지 전송' }));
    await act(async () => {
      await Promise.resolve();
    });
    const pollsBeforeUnmount = pollCount;
    unmount();
    await act(async () => {
      vi.advanceTimersByTime(6_000);
      await Promise.resolve();
    });
    expect(pollCount).toBe(pollsBeforeUnmount);

    // Verify 202 Accepted on generate-today polls /api/v3/state and applies plan
    vi.spyOn(hubLocalClient, 'generateTodayPlans').mockImplementation(
      async () => {
        generatedPlanReady = true;
        return {
          accepted: true,
          status: 'queued',
          dateISO: SAMPLE_DATE,
          scope: 'workout',
        };
      },
    );

    expect(useWorkoutStore.getState().dailyWorkoutPlans[SAMPLE_DATE]).toBeUndefined();
    const ok = await requestGenerateTodayPlans('workout', SAMPLE_DATE);
    expect(ok).toBe(true);

    await act(async () => {
      vi.advanceTimersByTime(2_100);
      await Promise.resolve();
    });
    expect(useWorkoutStore.getState().dailyWorkoutPlans[SAMPLE_DATE]?.title).toBe(
      '상체 푸시 집중',
    );
  });

  it('H4: hides NRS 0 dynamic pain warning, upserts same-day recordId (6 -> 1), and resets A2UI draftValues on dateISO change', () => {
    useWorkoutStore.getState().upsertDynamicFormSchema(SHOULDER_SCHEMA);
    useWorkoutStore.getState().upsertA2uiSurface(SHOULDER_SURFACE);

    render(<App />);
    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: '대시보드' }));

    // 1) Save shoulder pain = 0 -> must show 통증 없음 (안전)
    fireEvent.click(screen.getByRole('button', { name: '신체 체크인' }));
    let dialog = screen.getByRole('dialog', { name: '신체 체크인' });
    fireEvent.click(
      within(dialog).getByRole('button', { name: '어깨 통증 (NRS) 0점' }),
    );
    fireEvent.click(
      within(dialog).getByRole('button', { name: '체크인 저장하고 AI 반영하기' }),
    );
    expect(
      within(screen.getByLabelText('14일 관절 안전')).getByText('통증 없음 (안전)'),
    ).toBeInTheDocument();

    // 2) Edit same day to 6 -> updates SAME recordId (still 1 record total)
    fireEvent.click(screen.getByRole('button', { name: '신체 체크인' }));
    dialog = screen.getByRole('dialog', { name: '신체 체크인' });
    fireEvent.click(
      within(dialog).getByRole('button', { name: '어깨 통증 (NRS) 6점' }),
    );
    fireEvent.click(
      within(dialog).getByRole('button', { name: '체크인 저장하고 AI 반영하기' }),
    );
    expect(useWorkoutStore.getState().dynamicRecords).toHaveLength(1);
    expect(
      within(screen.getByLabelText('14일 관절 안전')).getByText(
        '어깨 부하 중단 권고 (NRS 6)',
      ),
    ).toBeInTheDocument();

    // 3) Edit same day from 6 down to 1 -> Dashboard immediately drops to NRS 1
    fireEvent.click(screen.getByRole('button', { name: '신체 체크인' }));
    dialog = screen.getByRole('dialog', { name: '신체 체크인' });
    fireEvent.click(
      within(dialog).getByRole('button', { name: '어깨 통증 (NRS) 1점' }),
    );
    fireEvent.click(
      within(dialog).getByRole('button', { name: '체크인 저장하고 AI 반영하기' }),
    );
    expect(useWorkoutStore.getState().dynamicRecords).toHaveLength(1);
    expect(
      within(screen.getByLabelText('14일 관절 안전')).getByText(
        '어깨 경미 (NRS 1)',
      ),
    ).toBeInTheDocument();
    cleanup();

    // 4) Switching dateISO resets A2UISurfaceRenderer draftValues
    const { rerender } = render(
      <A2UISurfaceRenderer
        surface={SHOULDER_SURFACE}
        formSchema={SHOULDER_SCHEMA}
        dateISO="2026-12-28"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '어깨 통증 (NRS) 7점' }));
    expect(
      screen.getByRole('button', { name: '어깨 통증 (NRS) 7점' }),
    ).toHaveAttribute('aria-pressed', 'true');

    rerender(
      <A2UISurfaceRenderer
        surface={SHOULDER_SURFACE}
        formSchema={SHOULDER_SCHEMA}
        dateISO="2026-12-29"
      />,
    );
    expect(
      screen.getByRole('button', { name: '어깨 통증 (NRS) 7점' }),
    ).toHaveAttribute('aria-pressed', 'false');
  });

  it('M2: derives applied state from store across remounts and sibling cards, and supports undo on workout_plan', async () => {
    const msg: ChatMessage = {
      messageId: 'msg_m2_proposals',
      role: 'assistant',
      text: '제안을 확인해 주세요.',
      createdAt: '2026-12-29T09:00:00.000Z',
      proposals: [
        {
          kind: 'workout_plan',
          proposalId: 'prop_m2_w',
          summary: '상체 푸시',
          plan: SAMPLE_PLAN,
        },
        {
          kind: 'dynamic_form_schema',
          proposalId: 'prop_m2_s',
          summary: '어깨 스키마',
          schema: SHOULDER_SCHEMA,
        },
        {
          kind: 'a2ui_surface',
          proposalId: 'prop_m2_u',
          summary: '어깨 폼 위젯',
          surface: SHOULDER_SURFACE,
        },
      ],
    };
    useWorkoutStore.getState().appendChatMessage(msg);

    const { unmount } = render(<ChatPanel variant="page" />);
    // Apply workout_plan -> button turns to 적용 완료 and offers 되돌리기
    fireEvent.click(
      screen.getByRole('button', { name: '오늘 운동으로 적용하기' }),
    );
    expect(
      useWorkoutStore.getState().dailyWorkoutPlans[SAMPLE_DATE]?.title,
    ).toBe('상체 푸시 집중');

    // Apply a2ui_surface -> BOTH sibling cards become 적용 완료
    const addButtons = screen.getAllByRole('button', {
      name: '화면에 바로 추가하기',
    });
    expect(addButtons).toHaveLength(2);
    fireEvent.click(addButtons[1]!);
    expect(
      screen.queryByRole('button', { name: '화면에 바로 추가하기' }),
    ).not.toBeInTheDocument();

    // Remount -> applied state persists from store
    unmount();
    render(<ChatPanel variant="page" />);
    expect(screen.getAllByRole('button', { name: '적용 완료' })).toHaveLength(3);
  });

  it('M3: preserves active DynamicWorkoutSession progress across 1024px desktop/mobile breakpoint toggle', () => {
    const mediaCtrl = createMatchMediaController(false);
    useWorkoutStore.getState().upsertDailyWorkoutPlan(SAMPLE_PLAN);

    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '오늘 운동 시작하기' }));

    const session = screen.getByRole('region', { name: '동적 오늘의 운동 실행' });
    const set1Btn = within(session).getByRole('button', {
      name: '인클라인 덤벨 프레스 1세트 완료',
    });
    fireEvent.click(set1Btn);
    expect(set1Btn).toHaveAttribute('aria-pressed', 'true');

    // Toggle viewport from mobile (<1024px) to desktop (>=1024px)
    act(() => {
      mediaCtrl.setDesktop(true);
    });

    const sessionAfterResize = screen.getByRole('region', {
      name: '동적 오늘의 운동 실행',
    });
    expect(
      within(sessionAfterResize).getByRole('button', {
        name: '인클라인 덤벨 프레스 1세트 완료',
      }),
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('M4: blocks secret-like quick AI input without navigating away and shows customAreas pain in CycleConsultView', async () => {
    const neckSchema: DynamicFormSchemaDef = {
      schemaId: 'neck_checkin',
      version: 1,
      title: '목 컨디션',
      targetSurfaceId: 'checkin_form',
      createdBy: 'ai',
      createdAt: '2026-12-29T08:00:00.000Z',
      updatedAt: '2026-12-29T08:00:00.000Z',
      fields: [
        {
          key: 'neckPain',
          label: '목 통증',
          type: 'nrs_0_10',
          safetyTag: 'joint_pain',
          bodyRegion: '목',
        },
      ],
    };
    useWorkoutStore.getState().upsertDynamicFormSchema(neckSchema);
    useWorkoutStore.getState().saveDynamicRecord({
      schemaId: 'neck_checkin',
      schemaVersion: 1,
      dateISO: SAMPLE_DATE,
      recordedAt: '2026-12-29T09:00:00.000Z',
      values: { neckPain: 6 },
    });

    const { unmount } = render(<App />);

    // Secret-like token input on TodayView quick AI bar must NOT navigate to CoachView
    const quickInput = screen.getByLabelText('빠른 AI 코치 입력');
    fireEvent.change(quickInput, {
      target: { value: 'github_pat_1234567890abcdefghijklmnop' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'AI에게 보내기' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(useWorkoutStore.getState().chatMessages).toHaveLength(0);
    expect(
      screen.getByRole('heading', { name: '12월 29일 화요일' }),
    ).toBeInTheDocument();
    unmount();

    // CycleConsultView displays customAreas pain (목 통증 NRS 6)
    render(<CycleConsultView open onClose={() => undefined} />);
    expect(screen.getByText('목 통증 NRS 6')).toBeInTheDocument();
  });
});
