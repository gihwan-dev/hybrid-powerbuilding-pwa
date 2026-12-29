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
import {
  calculateWeeklyMuscleVolume,
  resolveMuscleGroupId,
} from '../../../domain/volume-engine';
import {
  HubLocalApiError,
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
import { WorkoutCompleteView } from '../../workout/WorkoutCompleteView';
import { WorkoutHistoryView } from '../../workout/WorkoutHistoryView';
import { ProposalCard } from '../ProposalCard';
import {
  flushPendingLocalHubV3Ops,
  persistV3EntityToLocalHub,
  resetV3EntityDeletionCache,
  stopAllHubPolling,
  syncLocalHubChatAndV3State,
} from '../chat-service';
import {
  formatCompletedExerciseSetsSummary,
  prepareWorkoutLogCompletionForApply,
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

  it('H1: preserves monotonic Relay upsert and delete tombstone timestamps under mobile clock skew so Undo never resurrects on Relay pull or Hub poll', async () => {
    const todayISO = getLocalTodayIso();
    // Hub clock is ahead of mobile clock by 2 seconds
    const hubAheadMs = Date.now() + 2_000;
    let mobileNowMs = hubAheadMs - 2_000;
    const hubProposalTs = new Date(hubAheadMs).toISOString();

    saveRelaySyncConfig({
      relayUrl: 'https://relay.example.test',
      deviceId: 'dev_mobile_skew',
      deviceToken: 'tok_mobile_skew_123456',
      deviceName: 'Skewed Mobile',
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

    const pushedLog: SyncEventInput[] = [];
    let serverSeqCounter = 1;
    let remotePullEvents: Array<{
      eventId: string;
      serverSeq: number;
      deviceId: string;
      entityType: 'workout_session';
      entityKey: string;
      payload: Record<string, unknown> | null;
      deleted: boolean;
      clientUpdatedAt: string;
      receivedAt: string;
    }> = [];

    const manager = createRelaySyncManager({
      store: useWorkoutStore,
      nowMs: () => mobileNowMs,
      isOnline: () => true,
      client: {
        claimPairingCode: vi.fn(),
        pullEvents: vi.fn(async () => ({
          events: remotePullEvents,
          latestSeq: serverSeqCounter,
          hasMore: false,
        })),
        pushEvents: vi.fn(async (_cfg, events: readonly SyncEventInput[]) => {
          pushedLog.push(...events);
          return {
            acceptedCount: events.length,
            duplicateCount: 0,
            latestSeq: serverSeqCounter + events.length,
            events: events.map((ev) => {
              serverSeqCounter += 1;
              return {
                eventId: ev.eventId,
                serverSeq: serverSeqCounter,
                duplicate: false,
              };
            }),
          };
        }),
        issueWsTicket: vi.fn(),
      },
    });

    const proposal = buildBackPtProposal(
      todayISO,
      { proposalId: 'prop_clock_skew_1' },
      { updatedAt: hubProposalTs },
    );

    render(<ProposalCard proposal={proposal} />);

    // 1. Mobile applies proposal while mobile clock is 2s behind Hub
    fireEvent.click(
      screen.getByRole('button', { name: '운동 완료로 기록하기' }),
    );
    const appliedLog = useWorkoutStore.getState().weightLogs[0]!;
    expect(Date.parse(appliedLog.updatedAt!)).toBeGreaterThan(hubAheadMs);

    await manager.syncNow();
    const upsertEvent = pushedLog.find(
      (ev) => ev.entityType === 'workout_session' && !ev.deleted,
    );
    expect(upsertEvent).toBeDefined();
    expect(Date.parse(upsertEvent!.clientUpdatedAt)).toBeGreaterThanOrEqual(
      Date.parse(appliedLog.updatedAt!),
    );

    // 2. Mobile taps 1-tap Undo 1 second later (mobile clock STILL behind Hub/upsert timestamp!)
    mobileNowMs += 1_000;
    expect(mobileNowMs).toBeLessThan(Date.parse(upsertEvent!.clientUpdatedAt));

    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
    expect(useWorkoutStore.getState().weightLogs).toHaveLength(0);

    await manager.syncNow();
    const deleteEvent = pushedLog.find(
      (ev) => ev.entityType === 'workout_session' && ev.deleted === true,
    );
    expect(deleteEvent).toBeDefined();
    // Delete tombstone MUST be strictly newer than the upsert timestamp despite slow mobile clock
    expect(Date.parse(deleteEvent!.clientUpdatedAt)).toBeGreaterThan(
      Date.parse(upsertEvent!.clientUpdatedAt),
    );

    // 3. Subsequent Relay pull echoing the older upsert MUST NOT resurrect the undone workout
    serverSeqCounter += 1;
    remotePullEvents = [
      {
        eventId: 'evt_echo_old_upsert',
        serverSeq: serverSeqCounter,
        deviceId: 'hub_1',
        entityType: 'workout_session',
        entityKey: appliedLog.id,
        payload: appliedLog as unknown as Record<string, unknown>,
        deleted: false,
        clientUpdatedAt: upsertEvent!.clientUpdatedAt,
        receivedAt: upsertEvent!.clientUpdatedAt,
      },
    ];
    await manager.syncNow();
    expect(useWorkoutStore.getState().weightLogs).toHaveLength(0);

    // 4. Subsequent Hub poll returning stale snapshot MUST NOT resurrect the undone workout
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });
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
      workoutSessions: [appliedLog],
      deletedWorkoutSessions: [
        {
          sessionId: appliedLog.id,
          deletedAt: deleteEvent!.clientUpdatedAt,
        },
      ],
      lastPulledSeq: serverSeqCounter,
    });
    await act(async () => {
      await syncLocalHubChatAndV3State('http://127.0.0.1:4318');
    });
    expect(useWorkoutStore.getState().weightLogs).toHaveLength(0);
  });

  it('M1: clamps append mergedDuration to 600 min, splits into a separate same-day session when exceeding 30 exercises, and drops non-retryable HTTP 400 Hub ops', async () => {
    const todayISO = getLocalTodayIso();

    // 1. Duration clamp at 600 min when total exercises <= 30
    const longMorningLog: WeightSessionLog = {
      id: 'long_am_1',
      dateISO: todayISO,
      dayKey: 'tue',
      cycleWeek: 2,
      title: '장시간 오전 세션',
      durationMinutes: 420,
      updatedAt: `${todayISO}T09:00:00.000Z`,
      exercises: [
        {
          exerciseId: 'ex_1',
          exerciseName: '벤치프레스',
          role: 'top',
          muscleGroup: 'chest',
          usedAlternative: false,
          sets: [
            { setNumber: 1, weightKg: 80, actualReps: 5, rir: 2, completed: true },
          ],
        },
      ],
    };
    const clampedPrepared = prepareWorkoutLogCompletionForApply(
      [longMorningLog],
      buildBackPtProposal(todayISO, {}, {
        mergeMode: 'append',
        durationMinutes: 300,
        exercises: [
          {
            exerciseId: 'ex_2',
            name: '랫 풀다운',
            muscleGroup: 'back',
            sets: [{ setNumber: 1, weightKg: 45, reps: 10 }],
          },
        ],
      }).completion,
      2,
    );
    expect(clampedPrepared.nextLog.id).toBe('long_am_1');
    expect(clampedPrepared.nextLog.durationMinutes).toBe(600);
    expect(clampedPrepared.nextLog.exercises).toHaveLength(2);

    // 2. Exceeding 30 exercises splits into a separate same-day session without mutating existing log
    const heavyExistingLog: WeightSessionLog = {
      id: 'heavy_am_25',
      dateISO: todayISO,
      dayKey: 'tue',
      cycleWeek: 2,
      title: '기존 25종목 세션',
      durationMinutes: 90,
      updatedAt: `${todayISO}T10:00:00.000Z`,
      exercises: Array.from({ length: 25 }, (_, idx) => ({
        exerciseId: `existing_ex_${idx + 1}`,
        exerciseName: `기존 종목 ${idx + 1}`,
        role: 'accessory' as const,
        muscleGroup: 'back',
        usedAlternative: false,
        sets: [
          { setNumber: 1, weightKg: 30, actualReps: 10, rir: 2, completed: true },
        ],
      })),
    };
    useWorkoutStore.getState().upsertWeightSessionLog(heavyExistingLog);

    const extra10Proposal = buildBackPtProposal(
      todayISO,
      { proposalId: 'prop_split_over_30' },
      {
        mergeMode: 'append',
        title: '오후 추가 10종목',
        durationMinutes: 50,
        exercises: Array.from({ length: 10 }, (_, idx) => ({
          exerciseId: `extra_ex_${idx + 1}`,
          name: `추가 종목 ${idx + 1}`,
          muscleGroup: 'back',
          sets: [{ setNumber: 1, weightKg: 25, reps: 12 }],
        })),
      },
    );

    render(<ProposalCard proposal={extra10Proposal} />);
    fireEvent.click(
      screen.getByRole('button', { name: '운동 완료로 기록하기' }),
    );

    const logsAfterSplit = useWorkoutStore.getState().weightLogs;
    expect(logsAfterSplit).toHaveLength(2);
    expect(logsAfterSplit[0]?.id).toBe('heavy_am_25');
    expect(logsAfterSplit[0]?.exercises).toHaveLength(25);
    expect(logsAfterSplit[1]?.id).not.toBe('heavy_am_25');
    expect(logsAfterSplit[1]?.exercises).toHaveLength(10);

    // Undo removes ONLY the split session while leaving existing 25-exercise session intact
    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
    expect(useWorkoutStore.getState().weightLogs).toHaveLength(1);
    expect(useWorkoutStore.getState().weightLogs[0]?.id).toBe('heavy_am_25');

    // 3. Non-retryable HTTP 400 Hub error discards the invalid op instead of retrying forever
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });
    const upsert400Spy = vi
      .spyOn(hubLocalClient, 'upsertV3Entity')
      .mockRejectedValue(
        new HubLocalApiError('Invalid workout_session payload', 400, 'validation_error'),
      );

    persistV3EntityToLocalHub(
      'workout_session',
      'bad_session_400',
      { id: 'bad_session_400', updatedAt: `${todayISO}T12:00:00.000Z` },
      `${todayISO}T12:00:00.000Z`,
    );
    await flushPendingLocalHubV3Ops('http://127.0.0.1:4318');
    expect(upsert400Spy).toHaveBeenCalledTimes(1);
    expect(
      localStorage.getItem('liftlog-hub-local-pending-v3-ops-v1'),
    ).toBeNull();

    // Subsequent flush does NOT retry the discarded HTTP 400 op
    await flushPendingLocalHubV3Ops('http://127.0.0.1:4318');
    expect(upsert400Spy).toHaveBeenCalledTimes(1);
  });

  it('M2: classifies muscleGroup strictly before exerciseName fallback and disambiguates compound exercise names', () => {
    // Explicit muscleGroup always takes priority over exerciseName keywords
    expect(resolveMuscleGroupId('shoulders', '덤벨 로우')).toBe('shoulders_arms');
    expect(resolveMuscleGroupId('어깨', '업라이트 로우')).toBe('shoulders_arms');
    expect(resolveMuscleGroupId('quads', '백 스쿼트')).toBe('quads');
    expect(resolveMuscleGroupId('chest', '케이블 플라이')).toBe('chest');

    // Fallback to exerciseName only when muscleGroup is missing or 'custom'
    expect(resolveMuscleGroupId('custom', 'Back Squat')).toBe('quads');
    expect(resolveMuscleGroupId(undefined, '로우 바 스쿼트')).toBe('quads');
    expect(resolveMuscleGroupId('custom', 'Rear Delt Fly')).toBe('shoulders_arms');
    expect(resolveMuscleGroupId('custom', '리어 델트 플라이')).toBe(
      'shoulders_arms',
    );
    expect(resolveMuscleGroupId('custom', '업라이트 로우')).toBe(
      'shoulders_arms',
    );
    expect(resolveMuscleGroupId(undefined, 'Upright Row')).toBe(
      'shoulders_arms',
    );
    expect(resolveMuscleGroupId('custom', '라잉 레그 컬')).toBe(
      'posterior_chain',
    );
    expect(resolveMuscleGroupId('custom', '스트레이트 암 풀다운')).toBe('back');
    expect(resolveMuscleGroupId('custom', '원암 덤벨 로우')).toBe('back');
  });

  it('L1 & L2: persists WorkoutCompleteView condition note to local Hub and renders duplicate exerciseIds in ProposalCard without React key warnings', () => {
    const todayISO = getLocalTodayIso();
    useHubDetectionStore.getState().setDetection({
      detected: true,
      baseUrl: 'http://127.0.0.1:4318',
    });

    const baseLog: WeightSessionLog = {
      id: 'dyn_session_complete_1',
      dateISO: todayISO,
      dayKey: 'tue',
      cycleWeek: 2,
      title: '오늘의 상체',
      sessionKind: 'ai_dynamic',
      durationMinutes: 45,
      updatedAt: `${todayISO}T10:00:00.000Z`,
      exercises: [
        {
          exerciseId: 'incline_press',
          exerciseName: '인클라인 덤벨 프레스',
          role: 'accessory',
          muscleGroup: 'chest',
          usedAlternative: false,
          sets: [
            { setNumber: 1, weightKg: 24, actualReps: 10, rir: 2, completed: true },
          ],
        },
      ],
    };
    useWorkoutStore.getState().upsertWeightSessionLog(baseLog);

    const upsertSpy = vi
      .spyOn(hubLocalClient, 'upsertV3Entity')
      .mockResolvedValue({
        ok: true,
        ignored: false,
        entityType: 'workout_session',
        entityKey: baseLog.id,
        updatedAt: `${todayISO}T10:05:00.000Z`,
      });

    const { unmount } = render(
      <WorkoutCompleteView
        result={{
          sessionId: baseLog.id,
          dateISO: todayISO,
          title: baseLog.title,
          durationMinutes: 45,
          tonnageKg: 240,
          completedExercises: 1,
          totalExercises: 1,
          completedSets: 1,
          topSetHighlight: '인클라인 덤벨 프레스 24kg 10회',
          safetyBadges: [],
          reason: '테스트 완료',
        }}
        onBackHome={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '매우 좋음' }));
    expect(upsertSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:4318',
      expect.objectContaining({
        entityType: 'workout_session',
        entityKey: baseLog.id,
        payload: expect.objectContaining({
          id: baseLog.id,
          note: '운동 후 컨디션: 매우 좋음',
        }),
      }),
    );
    unmount();

    // L2: duplicate exerciseId in workout_log_completion renders with zero React key warnings
    const consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const dupExerciseProposal = buildBackPtProposal(
      todayISO,
      { proposalId: 'prop_dup_ex_id' },
      {
        exercises: [
          {
            exerciseId: 'cable_row',
            name: '케이블 로우 (와이드)',
            muscleGroup: 'back',
            sets: [{ setNumber: 1, weightKg: 40, reps: 12 }],
          },
          {
            exerciseId: 'cable_row',
            name: '케이블 로우 (내로우)',
            muscleGroup: 'back',
            sets: [{ setNumber: 1, weightKg: 45, reps: 10 }],
          },
        ],
      },
    );

    render(<ProposalCard proposal={dupExerciseProposal} />);
    expect(screen.getByText('케이블 로우 (와이드)')).toBeInTheDocument();
    expect(screen.getByText('케이블 로우 (내로우)')).toBeInTheDocument();
    const keyWarnings = consoleErrorSpy.mock.calls.filter((args) =>
      args.some(
        (arg) => typeof arg === 'string' && arg.includes('same key'),
      ),
    );
    expect(keyWarnings).toHaveLength(0);
  });
});
