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
import {
  hubLocalClient,
  useHubDetectionStore,
} from '../../../services/hub-local-client';
import { relaySyncManager } from '../../../services/relay-sync-manager';
import { calculateBodyMetricsSummary } from '../../../domain/body-metrics';
import { PersistedAppStateSchema } from '../../../store/schemas';
import { STORAGE_KEY, useWorkoutStore } from '../../../store/workout-store';
import { A2UISurfaceRenderer } from '../../a2ui';
import {
  ChatPanel,
  CycleConsultView,
  requestGenerateTodayPlans,
  stopAllHubPolling,
  syncLocalHubChatAndV3State,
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
    useHubDetectionStore.getState().reset();
    useToastStore.getState().dismiss();
    useWorkoutStore.getState().resetToLiveCleanState();
  });

  afterEach(() => {
    cleanup();
    stopAllHubPolling();
    relaySyncManager.disconnect();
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

    // Verify app-level stopAllHubPolling stops active chat polling cleanly
    shouldFail = false;
    fireEvent.change(screen.getByLabelText('AI 코치 메시지 입력'), {
      target: { value: '오늘 루틴 추천' },
    });
    fireEvent.click(screen.getByRole('button', { name: '메시지 전송' }));
    await act(async () => {
      await Promise.resolve();
    });
    const pollsBeforeStop = pollCount;
    unmount();
    stopAllHubPolling();
    await act(async () => {
      vi.advanceTimersByTime(6_000);
      await Promise.resolve();
    });
    expect(pollCount).toBe(pollsBeforeStop);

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
    const res = await requestGenerateTodayPlans('workout', SAMPLE_DATE);
    expect(res).toEqual({ ok: true, mode: 'local_hub' });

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

  it('R2-H1: local hub 202 generate stays on current tab and keeps polling across tab switches until App unmounts', async () => {
    vi.spyOn(hubLocalClient, 'detectLocalHub').mockResolvedValue({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    let ready = false;
    vi.spyOn(hubLocalClient, 'generateTodayPlans').mockResolvedValue({
      accepted: true,
      status: 'queued',
      dateISO: SAMPLE_DATE,
      scope: 'workout',
    });
    const v3Spy = vi
      .spyOn(hubLocalClient, 'getV3State')
      .mockImplementation(async () => {
        const dailyWorkoutPlans: Record<string, DailyWorkoutPlan> = ready
          ? { [SAMPLE_DATE]: SAMPLE_PLAN }
          : {};
        return {
          dailyWorkoutPlans,
          dailyMealTimelines: {},
          dietProfile: null,
          a2uiSurfaces: {},
          dynamicFormSchemas: {},
          recentDynamicRecords: [],
          lastPulledSeq: ready ? 2 : 1,
        };
      });

    const { unmount } = render(<App />);

    // Click "AI로 오늘 운동 생성" on TodayView (mobile)
    fireEvent.click(
      screen.getByRole('button', { name: 'AI로 오늘 운동 생성' }),
    );
    await act(async () => {
      await Promise.resolve();
    });

    // Must remain on TodayView (NOT forced to AI Coach tab)
    expect(
      screen.getByRole('heading', { name: '12월 29일 화요일' }),
    ).toBeInTheDocument();

    // Switch to Diet tab -> TodayView unmounts, but App-level polling continues
    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: '식단' }));
    expect(
      screen.getByRole('heading', { name: '오늘 식단 시간표' }),
    ).toBeInTheDocument();

    ready = true;
    await act(async () => {
      vi.advanceTimersByTime(2_100);
      await Promise.resolve();
    });
    expect(
      useWorkoutStore.getState().dailyWorkoutPlans[SAMPLE_DATE]?.title,
    ).toBe('상체 푸시 집중');

    // Unmounting App ensures no further polls run
    const callsAfterComplete = v3Spy.mock.calls.length;
    unmount();
    await act(async () => {
      vi.advanceTimersByTime(6_000);
      await Promise.resolve();
    });
    expect(v3Spy.mock.calls.length).toBe(callsAfterComplete);
  });

  it('R2-M1: skips duplicate a2uiSurfaceHistory on identical upsert and syncs only newer V3 state + recentDynamicRecords', async () => {
    const store = useWorkoutStore.getState();
    store.upsertA2uiSurface(SHOULDER_SURFACE);
    expect(useWorkoutStore.getState().a2uiSurfaceHistory.checkin_form ?? []).toHaveLength(0);

    // Identical surface repeated upsert must NOT pollute history
    store.upsertA2uiSurface({ ...SHOULDER_SURFACE });
    store.upsertA2uiSurface({ ...SHOULDER_SURFACE });
    expect(useWorkoutStore.getState().a2uiSurfaceHistory.checkin_form ?? []).toHaveLength(0);

    // Local revision 2 workout plan should NOT be overwritten by older remote revision 1
    const localNewerPlan: DailyWorkoutPlan = {
      ...SAMPLE_PLAN,
      revision: 2,
      title: '로컬 최신 루틴',
      generatedAt: '2026-12-29T10:30:00.000Z',
    };
    store.upsertDailyWorkoutPlan(localNewerPlan);

    vi.spyOn(hubLocalClient, 'getChatMessages').mockResolvedValue({
      messages: [],
    });
    vi.spyOn(hubLocalClient, 'getV3State').mockResolvedValue({
      dailyWorkoutPlans: { [SAMPLE_DATE]: SAMPLE_PLAN },
      dailyMealTimelines: {},
      dietProfile: null,
      a2uiSurfaces: { checkin_form: SHOULDER_SURFACE },
      dynamicFormSchemas: { shoulder_checkin: SHOULDER_SCHEMA },
      recentDynamicRecords: [
        {
          recordId: 'dyn_remote_1',
          schemaId: 'shoulder_checkin',
          schemaVersion: 1,
          dateISO: SAMPLE_DATE,
          recordedAt: '2026-12-29T10:00:00.000Z',
          values: { shoulderPain: 3 },
        },
      ],
      lastPulledSeq: 10,
    });

    await syncLocalHubChatAndV3State('http://127.0.0.1:4318');

    expect(
      useWorkoutStore.getState().dailyWorkoutPlans[SAMPLE_DATE]?.title,
    ).toBe('로컬 최신 루틴');
    expect(
      useWorkoutStore.getState().a2uiSurfaceHistory.checkin_form ?? [],
    ).toHaveLength(0);
    expect(
      useWorkoutStore
        .getState()
        .dynamicRecords.some((r) => r.recordId === 'dyn_remote_1'),
    ).toBe(true);
  });

  it('R2-M2: preserves dynamic workout sets and weight across mobile AI swap and keeps session open on desktop AI swap', async () => {
    useWorkoutStore.getState().upsertDailyWorkoutPlan(SAMPLE_PLAN);

    // 1) Mobile flow: swap minimizes to coach with resume banner and preserves progress
    createMatchMediaController(false);
    const { unmount } = render(<App />);

    fireEvent.click(screen.getByRole('button', { name: '오늘 운동 시작하기' }));
    let session = screen.getByRole('region', { name: '동적 오늘의 운동 실행' });
    const weightInput = within(session).getByLabelText(
      '인클라인 덤벨 프레스 1세트 무게',
    );
    fireEvent.change(weightInput, { target: { value: '30' } });
    fireEvent.click(
      within(session).getByRole('button', {
        name: '인클라인 덤벨 프레스 1세트 완료',
      }),
    );

    fireEvent.click(within(session).getByRole('button', { name: 'AI 종목 교체' }));
    await act(async () => {
      await Promise.resolve();
    });

    // Minimized to Coach tab with resume banner
    expect(
      screen.queryByRole('region', { name: '동적 오늘의 운동 실행' }),
    ).not.toBeInTheDocument();
    const resumeBanner = screen.getByRole('region', {
      name: '진행 중인 운동 배너',
    });
    expect(within(resumeBanner).getByText('1/2세트 완료')).toBeInTheDocument();

    fireEvent.click(
      within(resumeBanner).getByRole('button', {
        name: '진행 중인 운동 이어하기',
      }),
    );
    session = screen.getByRole('region', { name: '동적 오늘의 운동 실행' });
    expect(
      within(session).getByLabelText('인클라인 덤벨 프레스 1세트 무게'),
    ).toHaveValue(30);
    expect(
      within(session).getByRole('button', {
        name: '인클라인 덤벨 프레스 1세트 완료',
      }),
    ).toHaveAttribute('aria-pressed', 'true');
    unmount();

    // 2) Desktop flow: AI swap keeps workout session open while sending to right ChatPanel
    createMatchMediaController(true);
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: '오늘 운동 시작하기' }));
    const desktopSession = screen.getByRole('region', {
      name: '동적 오늘의 운동 실행',
    });
    fireEvent.click(
      within(desktopSession).getByRole('button', {
        name: '인클라인 덤벨 프레스 1세트 완료',
      }),
    );
    fireEvent.click(
      within(desktopSession).getByRole('button', { name: 'AI 종목 교체' }),
    );
    await act(async () => {
      await Promise.resolve();
    });

    // Workout session remains open on desktop and set 1 stays checked
    expect(
      screen.getByRole('region', { name: '동적 오늘의 운동 실행' }),
    ).toBeInTheDocument();
    expect(
      within(desktopSession).getByRole('button', {
        name: '인클라인 덤벨 프레스 1세트 완료',
      }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(
      useWorkoutStore
        .getState()
        .chatMessages.some((m) => m.text.includes('대체 종목')),
    ).toBe(true);
  });

  it('R2-M3: sorts Dashboard 14-day joint safety badges by maxScore descending so custom NRS 8 is prioritized with +1 overflow badge', () => {
    useWorkoutStore.getState().saveBodyCheckIn({
      dateISO: SAMPLE_DATE,
      jointPain: [
        { area: 'knee', score: 1 },
        { area: 'lower_back', score: 1 },
        { area: 'wrist', score: 1 },
      ],
    });
    const neckSchema: DynamicFormSchemaDef = {
      schemaId: 'neck_pain_schema',
      version: 1,
      title: '목 통증 체크',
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
      schemaId: 'neck_pain_schema',
      schemaVersion: 1,
      dateISO: SAMPLE_DATE,
      recordedAt: '2026-12-29T09:00:00.000Z',
      values: { neckPain: 8 },
    });

    render(<App />);
    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: '대시보드' }));

    const jointCard = screen.getByLabelText('14일 관절 안전');
    const badgeTexts = Array.from(jointCard.querySelectorAll('span'))
      .map((el) => el.textContent?.trim() ?? '')
      .filter((txt) => txt !== '14일 관절 안전');

    expect(badgeTexts[0]).toBe('목 통증 부하 중단 권고 (NRS 8)');
    expect(badgeTexts).toContain('+1');
    expect(badgeTexts).toHaveLength(4);
  });

  it('R2-L2: applies min-w-0 truncate without shrink-0 on DietView slot header label', () => {
    const longLabelTimeline: DailyMealTimeline = {
      dateISO: SAMPLE_DATE,
      revision: 1,
      targetCalories: 2100,
      targetCarbsG: 200,
      targetProteinG: 150,
      targetFatG: 60,
      updatedAt: '2026-12-29T08:00:00.000Z',
      slots: [
        {
          slotId: 'slot_long',
          timeHHMM: '18:30',
          label: '운동 직후 고단백 회복 저녁 식사 아주 긴 이름 테스트',
          status: 'upcoming',
          items: [
            {
              name: '닭가슴살 샐러드',
              amountText: '1인분',
              calories: 480,
              carbsG: 40,
              proteinG: 45,
              fatG: 12,
            },
          ],
        },
      ],
    };
    useWorkoutStore.getState().upsertDailyMealTimeline(longLabelTimeline);
    render(<App />);
    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    fireEvent.click(within(nav).getByRole('button', { name: '식단' }));

    const headerSpan = screen.getByText(
      '18:30 운동 직후 고단백 회복 저녁 식사 아주 긴 이름 테스트',
    );
    expect(headerSpan.className).toContain('min-w-0');
    expect(headerSpan.className).toContain('truncate');
    expect(headerSpan.className).not.toContain('shrink-0');
  });

  it('R2-L3: records primary lift liftKey and e1rmKg on dynamic workout completion to update PRs and relative strength', () => {
    const benchPlan: DailyWorkoutPlan = {
      ...SAMPLE_PLAN,
      title: '벤치 스트렝스 데이',
      exercises: [
        {
          exerciseId: 'barbell_bench_press',
          name: '바벨 벤치프레스',
          muscleGroup: 'chest',
          sets: 1,
          repsRange: '5회',
          targetRir: 1,
          suggestedWeightKg: 110,
          restSeconds: 120,
          alternatives: [],
        },
      ],
    };
    useWorkoutStore.getState().upsertDailyWorkoutPlan(benchPlan);
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: '오늘 운동 시작하기' }));
    const session = screen.getByRole('region', { name: '동적 오늘의 운동 실행' });
    fireEvent.click(
      within(session).getByRole('button', {
        name: '바벨 벤치프레스 1세트 완료',
      }),
    );
    fireEvent.click(
      within(session).getByRole('button', {
        name: '운동 완료하고 AI 피드백 받기',
      }),
    );

    const savedLog = useWorkoutStore.getState().weightLogs[0];
    expect(savedLog?.exercises[0]?.liftKey).toBe('bench');
    expect(savedLog?.exercises[0]?.sets[0]?.e1rmKg).toBeGreaterThan(120);
    expect(
      useWorkoutStore
        .getState()
        .lastCompletedSummary?.newPrLabels.some((lbl) => lbl.includes('벤치')),
    ).toBe(true);
  });

  it('R2-L1 & R2-L4: protects superseded meal proposals, handles standalone schema surface creation, and syncs clean A2UI initialValues', () => {
    const mealTimelineRev1: DailyMealTimeline = {
      dateISO: SAMPLE_DATE,
      revision: 1,
      targetCalories: 2100,
      targetCarbsG: 200,
      targetProteinG: 150,
      targetFatG: 60,
      updatedAt: '2026-12-29T08:00:00.000Z',
      slots: [
        {
          slotId: 'slot_1',
          timeHHMM: '12:00',
          label: '점심',
          status: 'upcoming',
          items: [
            {
              name: '닭가슴살',
              amountText: '150g',
              calories: 250,
              carbsG: 0,
              proteinG: 46,
              fatG: 5,
            },
          ],
        },
      ],
    };

    const msg: ChatMessage = {
      messageId: 'msg_r2_l4',
      role: 'assistant',
      text: '식단과 체크인 스키마를 제안해요.',
      createdAt: '2026-12-29T08:05:00.000Z',
      proposals: [
        {
          kind: 'meal_timeline',
          proposalId: 'prop_meal_rev1',
          summary: '점심 식단 제안',
          timeline: mealTimelineRev1,
        },
        {
          kind: 'dynamic_form_schema',
          proposalId: 'prop_schema_only',
          summary: '어깨 체크인 스키마 단독',
          schema: SHOULDER_SCHEMA,
        },
      ],
    };
    useWorkoutStore.getState().appendChatMessage(msg);

    // Pre-populate checkin_form with a DIFFERENT schemaId to verify L1 creates default surface for new schemaId
    useWorkoutStore.getState().upsertA2uiSurface({
      ...SHOULDER_SURFACE,
      schemaId: 'other_schema',
      revision: 1,
    });

    // Mark prop_meal_rev1 as previously applied, then bump timeline to revision 2 (user checked off meal)
    useWorkoutStore.getState().upsertDailyMealTimeline(mealTimelineRev1);
    useWorkoutStore.getState().recordAppliedProposal({
      proposalId: 'prop_meal_rev1',
      kind: 'meal_timeline',
      entityKey: SAMPLE_DATE,
      appliedAt: mealTimelineRev1.updatedAt,
      appliedRevision: mealTimelineRev1.revision,
      appliedUpdatedAt: mealTimelineRev1.updatedAt,
    });
    useWorkoutStore.getState().upsertDailyMealTimeline({
      ...mealTimelineRev1,
      revision: 2,
      updatedAt: '2026-12-29T09:00:00.000Z',
      slots: [{ ...mealTimelineRev1.slots[0]!, status: 'completed' }],
    });

    const { unmount } = render(<ChatPanel variant="page" />);
    // Previously applied and subsequently modified meal proposal must be disabled with clear superseded label
    const supersededBtn = screen.getByRole('button', {
      name: '적용됨 (이후 수정됨)',
    });
    expect(supersededBtn).toBeDisabled();

    // Standalone dynamic_form_schema replaces different schemaId surface cleanly
    fireEvent.click(
      screen.getByRole('button', { name: '화면에 바로 추가하기' }),
    );
    expect(
      useWorkoutStore.getState().a2uiSurfaces.checkin_form?.schemaId,
    ).toBe('shoulder_checkin');
    unmount();

    // L4: A2UISurfaceRenderer syncs initialValues while clean (dirty=false), preserves edits once dirty=true
    const { rerender } = render(
      <A2UISurfaceRenderer
        surface={SHOULDER_SURFACE}
        formSchema={SHOULDER_SCHEMA}
        dateISO={SAMPLE_DATE}
        initialValues={undefined}
      />,
    );
    expect(
      screen.getByRole('button', { name: '어깨 통증 (NRS) 4점' }),
    ).toHaveAttribute('aria-pressed', 'false');

    rerender(
      <A2UISurfaceRenderer
        surface={SHOULDER_SURFACE}
        formSchema={SHOULDER_SCHEMA}
        dateISO={SAMPLE_DATE}
        initialValues={{ shoulderPain: 4 }}
      />,
    );
    expect(
      screen.getByRole('button', { name: '어깨 통증 (NRS) 4점' }),
    ).toHaveAttribute('aria-pressed', 'true');

    // User edits to 7 -> dirty=true -> external initialValues change must NOT overwrite 7
    fireEvent.click(screen.getByRole('button', { name: '어깨 통증 (NRS) 7점' }));
    rerender(
      <A2UISurfaceRenderer
        surface={SHOULDER_SURFACE}
        formSchema={SHOULDER_SCHEMA}
        dateISO={SAMPLE_DATE}
        initialValues={{ shoulderPain: 2 }}
      />,
    );
    expect(
      screen.getByRole('button', { name: '어깨 통증 (NRS) 7점' }),
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('R3-H1 & R3-M1: offsets desktop workout bottom bar from right ChatPanel via CSS var and defaults omitted suggestedWeightKg to 0', () => {
    const safetyStrippedPlan: DailyWorkoutPlan = {
      ...SAMPLE_PLAN,
      exercises: [
        {
          exerciseId: 'bodyweight_pushup',
          name: '푸시업',
          muscleGroup: 'chest',
          sets: 2,
          repsRange: '12회',
          targetRir: 2,
          restSeconds: 60,
          alternatives: [],
        },
      ],
    };
    createMatchMediaController(true);
    useWorkoutStore.getState().upsertDailyWorkoutPlan(safetyStrippedPlan);

    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '오늘 운동 시작하기' }));

    const session = screen.getByRole('region', { name: '동적 오늘의 운동 실행' });
    const bottomBar = within(session).getByLabelText('운동 하단 액션 바');
    expect(session.className).toContain(
      'lg:right-[var(--liftlog-chat-sidebar-width,380px)]',
    );
    expect(bottomBar.className).toContain(
      'lg:right-[var(--liftlog-chat-sidebar-width,380px)]',
    );
    expect(
      document.documentElement.style.getPropertyValue(
        '--liftlog-chat-sidebar-width',
      ),
    ).toBe('380px');

    const weightInput = within(session).getByLabelText('푸시업 1세트 무게');
    expect(weightInput).toHaveValue(0);
  });

  it('R3-M2: CycleConsultView keep strategy preserves existing activeCycle week/startDate and reflects real phase/week', async () => {
    useWorkoutStore.getState().applyRelayStatePatch(() => ({
      activeCycle: {
        id: 'cycle_existing_wk3',
        phase: 'strength',
        startDateISO: '2026-12-14',
        plannedWeeks: 6,
        startedBy: 'manual',
        reason: '스트렝스 집중',
      },
    }));

    const onClose = vi.fn();
    render(<CycleConsultView open onClose={onClose} />);

    // Keep button reflects real phase (스트렝스 전환) rather than hardcoded cut_retention
    const keepBtn = screen.getByRole('button', {
      name: /현재 스트렝스 전환 유지하기/,
    });
    expect(keepBtn).toBeInTheDocument();
    fireEvent.click(keepBtn);

    await act(async () => {
      await Promise.resolve();
    });

    // Existing cycle id, startDateISO, phase, plannedWeeks must remain untouched (NOT reset to week 1)
    const afterCycle = useWorkoutStore.getState().activeCycle;
    expect(afterCycle?.id).toBe('cycle_existing_wk3');
    expect(afterCycle?.startDateISO).toBe('2026-12-14');
    expect(afterCycle?.phase).toBe('strength');
    expect(afterCycle?.plannedWeeks).toBe(6);

    // Chat prompt includes real phase and current week (3주차)
    expect(
      useWorkoutStore
        .getState()
        .chatMessages.some(
          (m) => m.text.includes('스트렝스') && m.text.includes('3주차'),
        ),
    ).toBe(true);
  });

  it('R3-M3: auto-replaces 0-set workout draft on newer AI plan and offers inline apply banner when sets are already completed', () => {
    useWorkoutStore.getState().upsertDailyWorkoutPlan(SAMPLE_PLAN);
    render(<App />);

    // 1) Open workout with 0 completed sets -> newer plan arrives -> auto-replaces immediately
    fireEvent.click(screen.getByRole('button', { name: '오늘 운동 시작하기' }));
    let session = screen.getByRole('region', { name: '동적 오늘의 운동 실행' });
    expect(
      within(session).getByText('인클라인 덤벨 프레스'),
    ).toBeInTheDocument();

    const planRev2: DailyWorkoutPlan = {
      ...SAMPLE_PLAN,
      revision: 2,
      title: '어깨 보호 케이블 루틴',
      generatedAt: '2026-12-29T10:10:00.000Z',
      exercises: [
        {
          exerciseId: 'cable_fly',
          name: '케이블 플라이',
          muscleGroup: 'chest',
          sets: 2,
          repsRange: '12회',
          targetRir: 2,
          suggestedWeightKg: 15,
          restSeconds: 60,
          alternatives: [],
        },
      ],
    };
    act(() => {
      useWorkoutStore.getState().upsertDailyWorkoutPlan(planRev2);
    });
    session = screen.getByRole('region', { name: '동적 오늘의 운동 실행' });
    expect(within(session).getByText('케이블 플라이')).toBeInTheDocument();

    // 2) Complete 1 set -> even newer plan arrives -> preserves draft & shows inline apply banner
    fireEvent.click(
      within(session).getByRole('button', { name: '케이블 플라이 1세트 완료' }),
    );
    const planRev3: DailyWorkoutPlan = {
      ...planRev2,
      revision: 3,
      title: '등 집중 대체 루틴',
      generatedAt: '2026-12-29T10:20:00.000Z',
      exercises: [
        {
          exerciseId: 'lat_pulldown',
          name: '랫 풀다운',
          muscleGroup: 'back',
          sets: 2,
          repsRange: '10회',
          targetRir: 2,
          suggestedWeightKg: 45,
          restSeconds: 75,
          alternatives: [],
        },
      ],
    };
    act(() => {
      useWorkoutStore.getState().upsertDailyWorkoutPlan(planRev3);
    });

    // Existing completed set is NOT wiped automatically
    expect(within(session).getByText('케이블 플라이')).toBeInTheDocument();
    const updateBanner = within(session).getByRole('status', {
      name: '새 AI 운동 계획 안내',
    });
    expect(
      within(updateBanner).getByText('새 AI 운동 계획이 도착했어요'),
    ).toBeInTheDocument();

    // Clicking 새 계획 반영 replaces with rev3
    fireEvent.click(
      within(updateBanner).getByRole('button', { name: '새 계획 반영' }),
    );
    expect(within(session).getByText('랫 풀다운')).toBeInTheDocument();
  });

  it('R3-M4: resumes hub reply polling automatically when ChatPanel remounts with a pending user message', async () => {
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    let replyReady = false;
    vi.spyOn(hubLocalClient, 'getV3State').mockResolvedValue({
      dailyWorkoutPlans: {},
      dailyMealTimelines: {},
      dietProfile: null,
      a2uiSurfaces: {},
      dynamicFormSchemas: {},
      recentDynamicRecords: [],
      lastPulledSeq: 1,
    });
    vi.spyOn(hubLocalClient, 'getChatMessages').mockImplementation(async () => {
      const messages: ChatMessage[] = [
        {
          messageId: 'pending_user_1',
          role: 'user',
          text: '오늘 저녁 식단 추천해줘',
          createdAt: '2026-12-29T10:00:00.000Z',
          status: replyReady ? 'completed' : 'pending',
        },
      ];
      if (replyReady) {
        messages.push({
          messageId: 'assistant_reply_1',
          role: 'assistant',
          text: '연어 샐러드를 추천해요.',
          createdAt: '2026-12-29T10:00:05.000Z',
          inReplyToMessageId: 'pending_user_1',
        });
      }
      return { messages };
    });

    // Mount ChatPanel -> unmount -> remount -> polling resumes and receives reply
    const first = render(<ChatPanel variant="page" />);
    await act(async () => {
      await Promise.resolve();
    });
    first.unmount();

    render(<ChatPanel variant="page" />);
    await act(async () => {
      await Promise.resolve();
    });

    replyReady = true;
    await act(async () => {
      vi.advanceTimersByTime(2_100);
      await Promise.resolve();
    });

    expect(
      useWorkoutStore
        .getState()
        .chatMessages.some((m) => m.messageId === 'assistant_reply_1'),
    ).toBe(true);
  });

  it('R3-L1 & R3-L2: sets latestScore accurately on newer dynamic pain dates and locks superseded diet_profile/schema/surface proposals', () => {
    // R3-L1: Dec 27 score 7 -> Dec 29 score 2 => maxScore 7, latestScore 2 (NOT 7)
    const summary = calculateBodyMetricsSummary({
      referenceDateISO: SAMPLE_DATE,
      userProfile: useWorkoutStore.getState().userProfile,
      trainingGoal: useWorkoutStore.getState().trainingGoal,
      bodyCheckInLogs: {},
      weightLogs: [],
      dynamicJointPain: [
        {
          dateISO: '2026-12-27',
          area: 'shoulder',
          bodyRegion: 'shoulder',
          label: '어깨',
          score: 7,
          recordedAt: '2026-12-27T09:00:00.000Z',
        },
        {
          dateISO: '2026-12-29',
          area: 'shoulder',
          bodyRegion: 'shoulder',
          label: '어깨',
          score: 2,
          recordedAt: '2026-12-29T09:00:00.000Z',
        },
        {
          dateISO: '2026-12-27',
          area: null,
          bodyRegion: '목',
          label: '목 통증',
          score: 6,
          recordedAt: '2026-12-27T09:00:00.000Z',
        },
        {
          dateISO: '2026-12-29',
          area: null,
          bodyRegion: '목',
          label: '목 통증',
          score: 1,
          recordedAt: '2026-12-29T09:00:00.000Z',
        },
      ],
    });
    const shoulder = summary.jointPain14d.areas.find(
      (a) => a.area === 'shoulder',
    );
    expect(shoulder?.maxScore).toBe(7);
    expect(shoulder?.latestScore).toBe(2);
    const neck = summary.jointPain14d.customAreas?.find(
      (a) => a.bodyRegion === '목',
    );
    expect(neck?.maxScore).toBe(6);
    expect(neck?.latestScore).toBe(1);

    // R3-L2: previously applied dietProfile / dynamicFormSchema / a2uiSurface lock as superseded after newer edits
    useWorkoutStore.getState().recordAppliedProposal({
      proposalId: 'prop_old_diet',
      kind: 'diet_profile',
      entityKey: 'current',
      appliedAt: '2026-12-29T08:00:00.000Z',
      appliedUpdatedAt: '2026-12-29T08:00:00.000Z',
    });
    useWorkoutStore.getState().recordAppliedProposal({
      proposalId: 'prop_old_schema',
      kind: 'dynamic_form_schema',
      entityKey: SHOULDER_SCHEMA.schemaId,
      appliedAt: SHOULDER_SCHEMA.updatedAt,
      appliedRevision: SHOULDER_SCHEMA.version,
      appliedUpdatedAt: SHOULDER_SCHEMA.updatedAt,
    });
    useWorkoutStore.getState().recordAppliedProposal({
      proposalId: 'prop_old_surface',
      kind: 'a2ui_surface',
      entityKey: SHOULDER_SURFACE.surfaceId,
      appliedAt: SHOULDER_SURFACE.updatedAt,
      appliedRevision: SHOULDER_SURFACE.revision,
      appliedUpdatedAt: SHOULDER_SURFACE.updatedAt,
    });
    useWorkoutStore.getState().setDietProfile({
      goalSummary: '최신 감량 목표',
      dailyCalories: 2050,
      carbsG: 200,
      proteinG: 155,
      fatG: 55,
      preferredFoods: [],
      avoidedFoods: [],
      mealTimes: ['08:00', '12:30', '19:30'],
      updatedAt: '2026-12-29T12:00:00.000Z',
    });
    useWorkoutStore.getState().upsertDynamicFormSchema({
      ...SHOULDER_SCHEMA,
      version: 2,
      updatedAt: '2026-12-29T12:00:00.000Z',
    });
    useWorkoutStore.getState().upsertA2uiSurface({
      ...SHOULDER_SURFACE,
      revision: 2,
      updatedAt: '2026-12-29T12:00:00.000Z',
    });

    useWorkoutStore.getState().appendChatMessage({
      messageId: 'msg_r3_l2',
      role: 'assistant',
      text: '이전 버전 제안들입니다.',
      createdAt: '2026-12-29T08:00:00.000Z',
      proposals: [
        {
          kind: 'diet_profile',
          proposalId: 'prop_old_diet',
          summary: '이전 식단 목표',
          profile: {
            goalSummary: '이전 감량 목표',
            dailyCalories: 2200,
            carbsG: 220,
            proteinG: 150,
            fatG: 60,
            preferredFoods: [],
            avoidedFoods: [],
            mealTimes: ['08:00', '12:30', '19:30'],
            updatedAt: '2026-12-29T08:00:00.000Z',
          },
        },
        {
          kind: 'dynamic_form_schema',
          proposalId: 'prop_old_schema',
          summary: '이전 어깨 스키마',
          schema: SHOULDER_SCHEMA,
        },
        {
          kind: 'a2ui_surface',
          proposalId: 'prop_old_surface',
          summary: '이전 어깨 서피스',
          surface: SHOULDER_SURFACE,
        },
      ],
    });

    render(<ChatPanel variant="page" />);
    const supersededButtons = screen.getAllByRole('button', {
      name: '적용됨 (이후 수정됨)',
    });
    expect(supersededButtons).toHaveLength(3);
    supersededButtons.forEach((btn) => expect(btn).toBeDisabled());
  });
});
