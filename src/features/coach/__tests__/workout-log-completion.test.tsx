import '@testing-library/jest-dom/vitest';
import type { ChatProposal, SyncEventInput } from '@liftlog/sync-protocol';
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
import { getMondayIsoDate } from '../../../domain/fatigue-engine';
import type { WeightSessionLog } from '../../../domain/types';
import { calculateWeeklyMuscleVolume } from '../../../domain/volume-engine';
import {
  hubLocalClient,
  useHubDetectionStore,
} from '../../../services/hub-local-client';
import { createRelaySyncManager } from '../../../services/relay-sync-manager';
import {
  saveRelaySyncConfig,
  saveRelaySyncMeta,
} from '../../../services/relay-sync-storage';
import { getLocalTodayIso, useWorkoutStore } from '../../../store/workout-store';
import { TodayView } from '../../today/TodayView';
import { WorkoutHistoryView } from '../../workout/WorkoutHistoryView';
import { ProposalCard } from '../ProposalCard';
import {
  resetV3EntityDeletionCache,
  stopAllHubPolling,
  syncLocalHubChatAndV3State,
} from '../chat-service';
import {
  formatCompletedExerciseSetsSummary,
  resolveProposalApplyStatus,
} from '../proposal-apply';

function buildBackPtProposal(
  dateISO: string,
  overrides?: Partial<
    Extract<ChatProposal, { kind: 'workout_log_completion' }>
  >,
  completionOverrides?: Partial<
    Extract<ChatProposal, { kind: 'workout_log_completion' }>['completion']
  >,
): Extract<ChatProposal, { kind: 'workout_log_completion' }> {
  return {
    kind: 'workout_log_completion',
    proposalId: 'prop_pt_back_5ex_19sets',
    summary: '등 PT 5종목 19세트 완료 기록을 오늘 운동에 반영해요.',
    ...overrides,
    completion: {
      dateISO,
      title: '등 PT 완료 기록',
      sessionKind: 'pt',
      mergeMode: 'replace',
      durationMinutes: 60,
      overallNotes: '견갑 하강과 지면 지지 집중',
      exercises: [
        {
          exerciseId: 'straight_arm_pulldown',
          name: '스트레이트 암 풀다운',
          muscleGroup: 'back',
          note: '팔 진행 방향 발 같이 누르기',
          sets: [
            { setNumber: 1, weightKg: 20, reps: 20 },
            { setNumber: 2, weightKg: 25, reps: 10 },
            { setNumber: 3, weightKg: 30, reps: 10 },
            { setNumber: 4, weightKg: 35, reps: 10 },
            { setNumber: 5, weightKg: 35, reps: 10 },
          ],
        },
        {
          exerciseId: 'lat_pulldown',
          name: '랫 풀다운',
          muscleGroup: 'back',
          sets: [
            { setNumber: 1, weightKg: 40, reps: 12 },
            { setNumber: 2, weightKg: 45, reps: 10 },
            { setNumber: 3, weightKg: 50, reps: 10 },
            { setNumber: 4, weightKg: 50, reps: 10 },
          ],
        },
        {
          exerciseId: 'seated_cable_row',
          name: '시티드 케이블 로우',
          muscleGroup: 'back',
          sets: [
            { setNumber: 1, weightKg: 45, reps: 12 },
            { setNumber: 2, weightKg: 50, reps: 10 },
            { setNumber: 3, weightKg: 55, reps: 10 },
            { setNumber: 4, weightKg: 55, reps: 10 },
          ],
        },
        {
          exerciseId: 'one_arm_db_row',
          name: '원암 덤벨 로우',
          muscleGroup: 'back',
          sets: [
            { setNumber: 1, weightKg: 22, reps: 10 },
            { setNumber: 2, weightKg: 24, reps: 10 },
            { setNumber: 3, weightKg: 24, reps: 10 },
          ],
        },
        {
          exerciseId: 'assisted_pullup',
          name: '어시스트 풀업',
          muscleGroup: 'back',
          sets: [
            { setNumber: 1, weightKg: 0, reps: 12 },
            { setNumber: 2, weightKg: 0, reps: 10 },
            { setNumber: 3, weightKg: 0, reps: 10 },
          ],
        },
      ],
      updatedAt: `${dateISO}T11:00:00.000Z`,
      ...completionOverrides,
    },
  };
}

describe('workout_log_completion 7th proposal card, TodayView/History/Volume, mergeMode, Undo, and Hub/Relay sync', () => {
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

  it('formats consecutive identical sets compactly and renders the 7th ProposalCard cleanly', () => {
    const formatted = formatCompletedExerciseSetsSummary([
      { weightKg: 20, reps: 20 },
      { weightKg: 25, reps: 10 },
      { weightKg: 30, reps: 10 },
      { weightKg: 35, reps: 10 },
      { weightKg: 35, reps: 10 },
    ]);
    expect(formatted).toBe('20kg x 20, 25kg x 10, 30kg x 10, 35kg x 10 (2세트)');

    const todayISO = getLocalTodayIso();
    const proposal = buildBackPtProposal(todayISO);

    render(<ProposalCard proposal={proposal} />);

    expect(screen.getByText('운동 완료 기록 반영')).toBeInTheDocument();
    expect(screen.getByText('PT')).toBeInTheDocument();
    expect(screen.getByText('등 PT 완료 기록')).toBeInTheDocument();
    expect(screen.getByText('5개 종목')).toBeInTheDocument();
    expect(screen.getByText('19세트')).toBeInTheDocument();
    expect(
      screen.getByText(
        '20kg x 20, 25kg x 10, 30kg x 10, 35kg x 10 (2세트)',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText('메모: 팔 진행 방향 발 같이 누르기'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '운동 완료로 기록하기' }),
    ).toBeEnabled();
  });

  it('applies PT workout_log_completion in 1 tap, reflects immediately in TodayView, WorkoutHistoryView, weekly back volume, Hub, and cleanly Undoes without Hub resurrection', async () => {
    const todayISO = getLocalTodayIso();
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    const upsertSpy = vi
      .spyOn(hubLocalClient, 'upsertV3Entity')
      .mockResolvedValue({
        ok: true,
        ignored: false,
        entityType: 'workout_session',
        entityKey: 'pt_session_mock',
        updatedAt: `${todayISO}T11:05:00.000Z`,
      });
    const deleteSpy = vi
      .spyOn(hubLocalClient, 'deleteV3Entity')
      .mockResolvedValue({
        ok: true,
        ignored: false,
        entityType: 'workout_session',
        entityKey: 'pt_session_mock',
        deletedAt: `${todayISO}T11:06:00.000Z`,
      });

    const proposal = buildBackPtProposal(todayISO);

    render(
      <>
        <AppToaster />
        <ProposalCard proposal={proposal} />
        <TodayView onOpenSettings={vi.fn()} />
        <WorkoutHistoryView onGoToday={vi.fn()} />
      </>,
    );

    // Before apply: TodayView has no completed workout
    expect(screen.queryByText('오늘 운동 완료')).not.toBeInTheDocument();

    // 1-tap apply
    fireEvent.click(
      screen.getByRole('button', { name: '운동 완료로 기록하기' }),
    );

    // Store updated with completed PT session + draft cleared timestamp recorded
    const stateAfterApply = useWorkoutStore.getState();
    expect(stateAfterApply.weightLogs).toHaveLength(1);
    const savedLog = stateAfterApply.weightLogs[0]!;
    expect(savedLog.dateISO).toBe(todayISO);
    expect(savedLog.sessionKind).toBe('pt');
    expect(savedLog.exercises).toHaveLength(5);
    expect(stateAfterApply.workoutDraftClearedAtByDate[todayISO]).toBeGreaterThan(
      0,
    );

    // Hub persistence called with workout_session
    expect(upsertSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:4318',
      expect.objectContaining({
        entityType: 'workout_session',
        entityKey: savedLog.id,
        payload: expect.objectContaining({
          id: savedLog.id,
          title: '등 PT 완료 기록',
          sessionKind: 'pt',
        }),
      }),
    );

    // TodayView immediately shows completed status + metrics
    expect(screen.getByText('오늘 운동 완료')).toBeInTheDocument();
    expect(
      screen.getAllByText('등 PT 완료 기록').length,
    ).toBeGreaterThanOrEqual(2);

    // Weekly muscle volume engine counts all 19 back sets for DashboardView
    const weeklyVol = calculateWeeklyMuscleVolume({
      weekStartISO: getMondayIsoDate(todayISO),
      weightLogs: stateAfterApply.weightLogs,
      cycleWeek: stateAfterApply.currentCycleWeek,
    });
    const backSummary = weeklyVol.find((item) => item.muscleGroup === 'back');
    expect(backSummary?.completedSets).toBe(19);

    // Card shows disabled '적용 완료' and inline '되돌리기' button
    expect(screen.getByRole('button', { name: '적용 완료' })).toBeDisabled();
    const inlineUndoButtons = screen.getAllByRole('button', {
      name: '되돌리기',
    });
    expect(inlineUndoButtons.length).toBeGreaterThanOrEqual(1);

    // 1-tap inline Undo removes log, calls Hub delete, and restores TodayView
    fireEvent.click(inlineUndoButtons[0]!);

    await waitFor(() => {
      expect(useWorkoutStore.getState().weightLogs).toHaveLength(0);
    });
    expect(deleteSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:4318',
      expect.objectContaining({
        entityType: 'workout_session',
        entityKey: savedLog.id,
      }),
    );
    expect(screen.queryByText('오늘 운동 완료')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '운동 완료로 기록하기' }),
    ).toBeEnabled();

    // Subsequent stale Hub poll returning the undone workout_session MUST NOT resurrect it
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
      workoutSessions: [savedLog],
      deletedWorkoutSessions: [],
      lastPulledSeq: 12,
    });

    await act(async () => {
      await syncLocalHubChatAndV3State('http://127.0.0.1:4318');
    });

    expect(useWorkoutStore.getState().weightLogs).toHaveLength(0);
  });

  it('supports mergeMode="append" (preserving existing exercises) and mergeMode="replace" (restoring previous log on Undo) plus superseded state after manual edit', async () => {
    const todayISO = getLocalTodayIso();
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });
    const upsertSpy = vi
      .spyOn(hubLocalClient, 'upsertV3Entity')
      .mockResolvedValue({
        ok: true,
        ignored: false,
        entityType: 'workout_session',
        entityKey: 'existing_am_1',
        updatedAt: `${todayISO}T15:00:00.000Z`,
      });

    // Seed morning session with newer timestamp than incoming LLM timestamp
    const existingMorningLog: WeightSessionLog = {
      id: 'existing_am_1',
      dateISO: todayISO,
      dayKey: 'tue',
      cycleWeek: 2,
      title: '오전 가슴 운동',
      sessionKind: 'manual',
      durationMinutes: 35,
      note: '오전 컨디션 양호',
      updatedAt: `${todayISO}T14:00:00.000Z`,
      exercises: [
        {
          exerciseId: 'bench_top',
          exerciseName: '벤치프레스',
          role: 'top',
          liftKey: 'bench',
          muscleGroup: 'chest',
          usedAlternative: false,
          sets: [
            {
              setNumber: 1,
              weightKg: 80,
              actualReps: 5,
              rir: 2,
              completed: true,
            },
          ],
        },
      ],
    };
    useWorkoutStore.getState().upsertWeightSessionLog(existingMorningLog);

    // 1. Append proposal (evening PT added onto morning workout)
    const appendProposal = buildBackPtProposal(
      todayISO,
      { proposalId: 'prop_append_evening_pt' },
      {
        mergeMode: 'append',
        title: '저녁 등 PT',
        durationMinutes: 45,
        exercises: [
          {
            exerciseId: 'lat_pulldown',
            name: '랫 풀다운',
            muscleGroup: 'back',
            sets: [
              { setNumber: 1, weightKg: 45, reps: 10 },
              { setNumber: 2, weightKg: 50, reps: 10 },
            ],
          },
        ],
        updatedAt: `${todayISO}T12:00:00.000Z`, // Older than existing 14:00Z!
      },
    );

    const { unmount } = render(<ProposalCard proposal={appendProposal} />);
    expect(screen.getByText('기존 기록에 추가')).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: '운동 완료로 기록하기' }),
    );

    const appended = useWorkoutStore.getState().weightLogs[0]!;
    expect(appended.id).toBe('existing_am_1');
    expect(appended.exercises).toHaveLength(2);
    expect(appended.exercises[0]?.exerciseName).toBe('벤치프레스');
    expect(appended.exercises[1]?.exerciseName).toBe('랫 풀다운');
    expect(appended.durationMinutes).toBe(80);
    expect(Date.parse(appended.updatedAt!)).toBeGreaterThan(
      Date.parse(existingMorningLog.updatedAt!),
    );

    // Undo restores the original 1-exercise morning log with monotonic updatedAt
    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
    const restoredAfterAppendUndo = useWorkoutStore.getState().weightLogs[0]!;
    expect(restoredAfterAppendUndo.exercises).toHaveLength(1);
    expect(restoredAfterAppendUndo.title).toBe('오전 가슴 운동');
    expect(Date.parse(restoredAfterAppendUndo.updatedAt!)).toBeGreaterThan(
      Date.parse(appended.updatedAt!),
    );
    unmount();

    // 2. Replace proposal shows overwrite warning badge, replaces exercises, and transitions to superseded after manual edit
    const replaceProposal = buildBackPtProposal(
      todayISO,
      { proposalId: 'prop_replace_pt' },
      {
        mergeMode: 'replace',
        title: '등 PT 교체 기록',
        exercises: [
          {
            exerciseId: 'seated_row',
            name: '시티드 로우',
            muscleGroup: 'back',
            sets: [
              { setNumber: 1, weightKg: 40, reps: 12, isWarmup: true },
              { setNumber: 2, weightKg: 55, reps: 10 },
              { setNumber: 3, weightKg: 55, reps: 10 },
            ],
          },
        ],
        updatedAt: `${todayISO}T12:00:00.000Z`,
      },
    );

    render(<ProposalCard proposal={replaceProposal} />);
    expect(screen.getByText('기존 기록 덮어쓰기')).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: '운동 완료로 기록하기' }),
    );

    const replaced = useWorkoutStore.getState().weightLogs[0]!;
    expect(replaced.title).toBe('등 PT 교체 기록');
    expect(replaced.exercises).toHaveLength(1);
    expect(replaced.exercises[0]?.exerciseName).toBe('시티드 로우');
    expect(upsertSpy).toHaveBeenCalled();

    // Warmup set excluded from weekly working volume (3 total sets, 1 warmup -> 2 working sets)
    const volAfterReplace = calculateWeeklyMuscleVolume({
      weekStartISO: getMondayIsoDate(todayISO),
      weightLogs: useWorkoutStore.getState().weightLogs,
      cycleWeek: 2,
    });
    expect(
      volAfterReplace.find((v) => v.muscleGroup === 'back')?.completedSets,
    ).toBe(2);

    // Manual edit after apply transitions card to '적용됨 (이후 수정됨)' and removes Undo button
    act(() => {
      useWorkoutStore
        .getState()
        .updateLatestWorkoutNote(replaced.id, '운동 후 폼롤러 마무리');
    });
    expect(
      screen.getByRole('button', { name: '적용됨 (이후 수정됨)' }),
    ).toBeDisabled();
    expect(
      screen.queryByRole('button', { name: '되돌리기' }),
    ).not.toBeInTheDocument();
  });

  it('never falsely locks an unapplied workout_log_completion and pushes workout_session via Relay sync while protecting against older remote events', async () => {
    const todayISO = getLocalTodayIso();
    const proposal = buildBackPtProposal(todayISO, {
      proposalId: 'prop_relay_pt_1',
    });

    // Existing log on same date with newer timestamp does NOT lock never-applied proposal
    const olderStatus = resolveProposalApplyStatus(proposal, {
      dailyWorkoutPlans: {},
      dailyMealTimelines: {},
      dietProfile: null,
      activeCycle: null,
      cycleHistory: [],
      a2uiSurfaces: {},
      dynamicFormSchemas: {},
      weightLogs: [
        {
          id: 'other_session_1',
          dateISO: todayISO,
          dayKey: 'tue',
          cycleWeek: 2,
          title: '다른 운동',
          updatedAt: `${todayISO}T23:59:00.000Z`,
          exercises: [],
        },
      ],
      appliedProposals: {},
    });
    expect(olderStatus).toBe('available');

    // Configure Relay sync and apply proposal
    saveRelaySyncConfig({
      relayUrl: 'https://relay.example.test',
      deviceId: 'dev_mobile_1',
      deviceToken: 'tok_mobile_test_123456',
      deviceName: 'Test Mobile',
      pairedAt: `${todayISO}T05:00:00.000Z`,
      enabled: true,
    });
    saveRelaySyncMeta({
      lastServerSeq: 1,
      initialPullCompleted: true,
      syncedHashes: {},
      entityUpdatedAt: {},
      lastSyncAt: `${todayISO}T05:00:00.000Z`,
      lastError: null,
      needsRepairing: false,
    });

    render(<ProposalCard proposal={proposal} />);
    fireEvent.click(
      screen.getByRole('button', { name: '운동 완료로 기록하기' }),
    );
    const appliedLog = useWorkoutStore.getState().weightLogs[0]!;

    const pushedEvents: SyncEventInput[] = [];
    const manager = createRelaySyncManager({
      store: useWorkoutStore,
      client: {
        claimPairingCode: vi.fn(),
        pullEvents: vi.fn(async () => ({
          events: [
            {
              eventId: 'evt_stale_remote_workout',
              serverSeq: 2,
              deviceId: 'hub_1',
              entityType: 'workout_session' as const,
              entityKey: appliedLog.id,
              payload: {
                ...appliedLog,
                title: '오래된 원격 운동',
                updatedAt: `${todayISO}T04:00:00.000Z`,
              },
              deleted: false,
              clientUpdatedAt: `${todayISO}T04:00:00.000Z`,
              receivedAt: `${todayISO}T04:00:01.000Z`,
            },
          ],
          latestSeq: 2,
          hasMore: false,
        })),
        pushEvents: vi.fn(async (_cfg, events: readonly SyncEventInput[]) => {
          pushedEvents.push(...events);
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

    // Freshly applied PT workout is NOT overwritten by older remote event and IS pushed to Relay
    expect(useWorkoutStore.getState().weightLogs[0]?.title).toBe(
      '등 PT 완료 기록',
    );
    expect(
      pushedEvents.some(
        (ev) =>
          ev.entityType === 'workout_session' &&
          ev.entityKey === appliedLog.id &&
          (ev.payload as { title?: string } | null)?.title === '등 PT 완료 기록',
      ),
    ).toBe(true);
  });
});
