import type { DailyWorkoutPlan } from '@liftlog/sync-protocol';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  Plus,
  Sparkles,
  Timer,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  OverlayScrollArea,
  triggerHapticLight,
  triggerHapticSuccess,
} from '../../components/ui';
import { calculateE1rm, inferPrimaryLiftKey } from '../../domain/e1rm-engine';
import type { WeightExerciseLog } from '../../domain/types';
import { useIsDesktop } from '../../hooks/useIsDesktop';
import { useWorkoutStore } from '../../store/workout-store';
import {
  persistV3EntityToLocalHub,
  sendCoachChatMessage,
  useAiGenerationStore,
  useElapsedSeconds,
} from '../coach/chat-service';

export interface CompletedDynamicWorkoutResult {
  sessionId: string;
  dateISO: string;
  title: string;
  durationMinutes: number;
  tonnageKg: number;
  completedExercises: number;
  totalExercises: number;
  completedSets: number;
  topSetHighlight: string | null;
  safetyBadges: string[];
  reason: string;
}

export interface SessionSetRow {
  setNumber: number;
  weightKg: number;
  reps: number;
  completed: boolean;
}

export interface SessionExerciseRow {
  exerciseId: string;
  name: string;
  muscleGroup: string;
  repsRange: string;
  targetRir: number;
  restSeconds: number;
  sets: SessionSetRow[];
}

export interface DynamicWorkoutDraft {
  plan: DailyWorkoutPlan;
  exercises: SessionExerciseRow[];
  expandedIndex: number;
  startedAtMs: number;
  restTargetEndTimeMs: number | null;
}

export interface DynamicWorkoutSessionProps {
  plan: DailyWorkoutPlan;
  draft?: DynamicWorkoutDraft;
  onChangeDraft?: (
    updater: (prev: DynamicWorkoutDraft) => DynamicWorkoutDraft,
  ) => void;
  pendingUpdatedPlan?: DailyWorkoutPlan | null;
  onApplyUpdatedPlan?: (plan: DailyWorkoutPlan) => void;
  onBack: () => void;
  onCompleted: (result: CompletedDynamicWorkoutResult) => void;
  onNavigateCoach?: () => void;
}

function parseDefaultReps(repsRange: string): number {
  const match = repsRange.match(/\d+/);
  if (!match) return 10;
  const parsed = Number(match[0]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 10;
}

export function createDynamicWorkoutDraft(
  plan: DailyWorkoutPlan,
): DynamicWorkoutDraft {
  return {
    plan,
    exercises: plan.exercises.map((ex) => {
      const defaultReps = parseDefaultReps(ex.repsRange);
      const defaultWeight = ex.suggestedWeightKg ?? 0;
      return {
        exerciseId: ex.exerciseId,
        name: ex.name,
        muscleGroup: ex.muscleGroup,
        repsRange: ex.repsRange,
        targetRir: ex.targetRir,
        restSeconds: ex.restSeconds || 90,
        sets: Array.from({ length: Math.max(1, ex.sets) }, (_, idx) => ({
          setNumber: idx + 1,
          weightKg: defaultWeight,
          reps: defaultReps,
          completed: false,
        })),
      };
    }),
    expandedIndex: 0,
    startedAtMs: Date.now(),
    restTargetEndTimeMs: null,
  };
}

function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = String(Math.floor(safe / 60)).padStart(2, '0');
  const secs = String(safe % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

export function DynamicWorkoutSession({
  plan,
  draft,
  onChangeDraft,
  pendingUpdatedPlan = null,
  onApplyUpdatedPlan,
  onBack,
  onCompleted,
  onNavigateCoach,
}: DynamicWorkoutSessionProps) {
  const saveDynamicWorkoutLog = useWorkoutStore((s) => s.saveDynamicWorkoutLog);
  const isDesktop = useIsDesktop();

  const [localDraft, setLocalDraft] = useState<DynamicWorkoutDraft>(() =>
    createDynamicWorkoutDraft(plan),
  );
  const activeDraft = draft ?? localDraft;
  const updateDraft = (
    updater: (prev: DynamicWorkoutDraft) => DynamicWorkoutDraft,
  ) => {
    if (onChangeDraft) {
      onChangeDraft(updater);
    } else {
      setLocalDraft(updater);
    }
  };

  const { exercises, expandedIndex, startedAtMs, restTargetEndTimeMs } =
    activeDraft;
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const [isAddingExercise, setIsAddingExercise] = useState(false);
  const [newExName, setNewExName] = useState('');
  const [newExSets, setNewExSets] = useState('3');
  const [newExReps, setNewExReps] = useState('10');
  const [newExWeight, setNewExWeight] = useState('20');
  const [isRequestingSwap, setIsRequestingSwap] = useState(false);
  const [swapStartedAtMs, setSwapStartedAtMs] = useState<number | null>(null);
  const chatTask = useAiGenerationStore((s) => s.chat);
  const isSwapPending =
    isRequestingSwap ||
    Boolean(chatTask?.active && chatTask.contextHint === 'workout_swap');
  const swapElapsed = useElapsedSeconds(
    isSwapPending ? (chatTask?.startedAtMs ?? swapStartedAtMs ?? Date.now()) : null,
  );

  useEffect(() => {
    const tick = () => setNowMs(Date.now());
    const timer = setInterval(tick, 500);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        tick();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  const elapsedSeconds = Math.max(
    0,
    Math.floor((nowMs - startedAtMs) / 1000),
  );
  const restSecondsLeft =
    restTargetEndTimeMs !== null
      ? Math.max(0, Math.ceil((restTargetEndTimeMs - nowMs) / 1000))
      : 0;

  useEffect(() => {
    if (restTargetEndTimeMs !== null && restSecondsLeft <= 0) {
      updateDraft((prev) =>
        prev.restTargetEndTimeMs === null
          ? prev
          : { ...prev, restTargetEndTimeMs: null },
      );
    }
  }, [restTargetEndTimeMs, restSecondsLeft]);

  const handleUpdateSet = (
    exIdx: number,
    setIdx: number,
    field: 'weightKg' | 'reps',
    raw: string,
  ) => {
    const num = Number(raw);
    const safeVal =
      !Number.isFinite(num) || num < 0
        ? 0
        : field === 'reps'
          ? Math.max(0, Math.round(num))
          : Math.max(0, Number(num.toFixed(2)));
    updateDraft((prev) => ({
      ...prev,
      exercises: prev.exercises.map((ex, i) =>
        i !== exIdx
          ? ex
          : {
              ...ex,
              sets: ex.sets.map((s, j) =>
                j !== setIdx ? s : { ...s, [field]: safeVal },
              ),
            },
      ),
    }));
  };

  const handleToggleSetComplete = (exIdx: number, setIdx: number) => {
    const targetEx = exercises[exIdx];
    const targetSet = targetEx?.sets[setIdx];
    if (!targetEx || !targetSet) return;
    const nextCompleted = !targetSet.completed;
    const now = Date.now();

    if (nextCompleted) {
      triggerHapticSuccess();
      setNowMs(now);
    } else {
      triggerHapticLight();
    }

    updateDraft((prev) => ({
      ...prev,
      exercises: prev.exercises.map((ex, i) =>
        i !== exIdx
          ? ex
          : {
              ...ex,
              sets: ex.sets.map((s, j) =>
                j !== setIdx ? s : { ...s, completed: nextCompleted },
              ),
            },
      ),
      ...(nextCompleted
        ? { restTargetEndTimeMs: now + (targetEx.restSeconds || 75) * 1000 }
        : {}),
    }));
  };

  const handleAddSet = (exIdx: number) => {
    triggerHapticLight();
    updateDraft((prev) => ({
      ...prev,
      exercises: prev.exercises.map((ex, i) => {
        if (i !== exIdx) return ex;
        const last = ex.sets[ex.sets.length - 1];
        return {
          ...ex,
          sets: [
            ...ex.sets,
            {
              setNumber: ex.sets.length + 1,
              weightKg: last?.weightKg ?? 0,
              reps: last?.reps ?? 10,
              completed: false,
            },
          ],
        };
      }),
    }));
  };

  const handleAddCustomExercise = () => {
    const trimmed = newExName.trim();
    if (!trimmed) {
      toast.error('종목 이름을 입력해 주세요');
      return;
    }
    const setsCount = Math.max(1, Math.min(10, Math.round(Number(newExSets) || 3)));
    const repsCount = Math.max(1, Math.min(50, Math.round(Number(newExReps) || 10)));
    const weightVal = Math.max(0, Number(newExWeight) || 0);

    const added: SessionExerciseRow = {
      exerciseId: `custom_${Date.now()}`,
      name: trimmed,
      muscleGroup: 'custom',
      repsRange: `${repsCount}회`,
      targetRir: 2,
      restSeconds: 75,
      sets: Array.from({ length: setsCount }, (_, idx) => ({
        setNumber: idx + 1,
        weightKg: weightVal,
        reps: repsCount,
        completed: false,
      })),
    };

    updateDraft((prev) => ({
      ...prev,
      exercises: [...prev.exercises, added],
      expandedIndex: prev.exercises.length,
    }));
    setNewExName('');
    setIsAddingExercise(false);
    triggerHapticSuccess();
    toast.success(`${trimmed} 종목을 추가했어요`);
  };

  const handleRequestAiSwap = async (exerciseName?: string) => {
    if (isSwapPending) return;
    triggerHapticLight();
    setIsRequestingSwap(true);
    setSwapStartedAtMs(Date.now());
    try {
      const prompt = exerciseName
        ? `오늘 운동 중 ${exerciseName} 대신 관절 부담이 적은 대체 종목을 추천해줘`
        : `오늘 운동(${plan.title})에서 대체 종목을 추천해줘`;
      const sent = await sendCoachChatMessage({
        text: prompt,
        dateISO: plan.dateISO,
        contextHint: 'workout_swap',
      });
      if (!sent) {
        toast.error('AI 코치에게 요청을 보내지 못했어요');
        return;
      }
      toast.success('AI 코치에게 대체 종목을 요청했어요');
      if (!isDesktop) {
        onNavigateCoach?.();
      }
    } finally {
      setIsRequestingSwap(false);
      setSwapStartedAtMs(null);
    }
  };

  const handleFinishWorkout = () => {
    const weightExercises: WeightExerciseLog[] = [];
    let completedExercises = 0;
    let completedSets = 0;
    let tonnageKg = 0;
    let topSetHighlight: string | null = null;
    let maxSetScore = -1;

    for (const ex of exercises) {
      const doneSets = ex.sets.filter((s) => s.completed);
      if (doneSets.length > 0) {
        completedExercises += 1;
      }
      for (const s of doneSets) {
        const safeReps = Math.max(0, Math.round(s.reps));
        const safeWeight = Math.max(0, Number(s.weightKg.toFixed(2)));
        completedSets += 1;
        const setVol = safeWeight * safeReps;
        tonnageKg += setVol;
        if (setVol > maxSetScore) {
          maxSetScore = setVol;
          topSetHighlight = `${ex.name} ${safeWeight}kg ${safeReps}회`;
        }
      }
      if (doneSets.length > 0) {
        const liftKey = inferPrimaryLiftKey(ex.exerciseId, ex.name);
        weightExercises.push({
          exerciseId: ex.exerciseId,
          exerciseName: ex.name,
          role: liftKey ? 'top' : 'accessory',
          ...(liftKey ? { liftKey } : {}),
          ...(ex.muscleGroup ? { muscleGroup: ex.muscleGroup } : {}),
          usedAlternative: false,
          sets: doneSets.map((s) => {
            const safeWeight = Math.max(0, Number(s.weightKg.toFixed(2)));
            const safeReps = Math.max(0, Math.round(s.reps));
            const computedE1rm =
              liftKey && safeWeight > 0 && safeReps > 0
                ? calculateE1rm(safeWeight, safeReps, ex.targetRir)
                : undefined;
            return {
              setNumber: s.setNumber,
              weightKg: safeWeight,
              actualReps: safeReps,
              rir: ex.targetRir,
              completed: true,
              ...(computedE1rm !== undefined && computedE1rm > 0
                ? { e1rmKg: computedE1rm }
                : {}),
            };
          }),
        });
      }
    }

    if (completedSets === 0 || weightExercises.length === 0) {
      toast.error('완료한 세트가 없어요. 최소 1세트를 체크해 주세요');
      return;
    }

    const durationMinutes = Math.max(
      1,
      Math.round((Date.now() - startedAtMs) / 60_000),
    );
    const savedSummary = saveDynamicWorkoutLog({
      dateISO: plan.dateISO,
      title: plan.title,
      durationMinutes,
      exercises: weightExercises,
    });
    if (!savedSummary) {
      toast.error('운동 기록을 저장하지 못했어요. 입력값을 확인해 주세요');
      return;
    }

    const persistedSession = useWorkoutStore
      .getState()
      .weightLogs.find((item) => item.id === savedSummary.sessionId);
    if (persistedSession) {
      persistV3EntityToLocalHub(
        'workout_session',
        persistedSession.id,
        persistedSession,
        persistedSession.updatedAt,
      );
    }

    triggerHapticSuccess();
    toast.success('오늘의 운동 기록을 저장했어요');

    onCompleted({
      sessionId: savedSummary.sessionId,
      dateISO: plan.dateISO,
      title: plan.title,
      durationMinutes,
      tonnageKg: Math.round(tonnageKg),
      completedExercises,
      totalExercises: exercises.length,
      completedSets,
      topSetHighlight,
      safetyBadges: plan.safetyBadges,
      reason: plan.reason,
    });
  };

  return (
    <div
      role="region"
      aria-label="동적 오늘의 운동 실행"
      className="fixed inset-0 z-50 flex flex-col bg-[#F2F4F6] text-[#191F28] lg:right-[var(--liftlog-chat-sidebar-width,380px)]"
    >
      <header className="sticky top-0 z-30 flex items-center justify-between gap-2 bg-[#F2F4F6]/95 px-4 pt-[calc(0.75rem+env(safe-area-inset-top,0px))] pb-3 backdrop-blur-sm">
        <div className="mx-auto flex w-full max-w-lg items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={onBack}
              aria-label="뒤로 가기"
              className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#191F28] transition-colors hover:bg-[#E5E8EB]"
            >
              <ArrowLeft className="h-5 w-5" aria-hidden="true" />
            </button>
            <h1 className="truncate text-[18px] font-bold text-[#191F28]">
              오늘의 운동
            </h1>
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#E5E8EB] bg-white px-2.5 py-1 text-[13px] font-bold text-[#191F28] tabular-nums">
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full bg-[#0064FF]"
              />
              <span>{formatClock(elapsedSeconds)}</span>
            </span>
          </div>

          <button
            type="button"
            disabled={isSwapPending}
            onClick={() => void handleRequestAiSwap()}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[#E5E8EB] bg-white px-3 py-1.5 text-[12px] font-bold text-[#4E5968] transition-colors hover:bg-[#E8F3FF] hover:text-[#0064FF] disabled:cursor-not-allowed disabled:opacity-70"
          >
            {isSwapPending ? (
              <>
                <Loader2
                  className="h-3.5 w-3.5 shrink-0 animate-spin text-[#0064FF]"
                  aria-hidden="true"
                />
                <span className="text-[#0064FF] tabular-nums">
                  AI 종목 추천 중 ({swapElapsed}초)
                </span>
              </>
            ) : (
              <span>AI 종목 교체</span>
            )}
          </button>
        </div>
      </header>

      <OverlayScrollArea
        orientation="vertical"
        className="min-h-0 flex-1"
        contentClassName="px-4 pb-44"
      >
        <div className="mx-auto w-full max-w-lg space-y-3.5">
          {pendingUpdatedPlan && onApplyUpdatedPlan ? (
            <section
              role="status"
              aria-label="새 AI 운동 계획 안내"
              className="flex items-center justify-between gap-3 rounded-[18px] border border-[#0064FF]/30 bg-white px-4 py-3 shadow-[0_2px_10px_rgba(25,31,40,0.04)]"
            >
              <div className="min-w-0">
                <p className="text-[13px] font-bold text-[#0064FF]">
                  새 AI 운동 계획이 도착했어요
                </p>
                <p className="truncate text-[12px] font-medium text-[#4E5968]">
                  {pendingUpdatedPlan.title}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  triggerHapticSuccess();
                  onApplyUpdatedPlan(pendingUpdatedPlan);
                  toast.success('새 AI 운동 계획을 반영했어요');
                }}
                className="min-h-9 shrink-0 cursor-pointer whitespace-nowrap rounded-[10px] bg-[#0064FF] px-3 text-[12px] font-bold text-white transition-colors hover:bg-[#1B64DA]"
              >
                새 계획 반영
              </button>
            </section>
          ) : null}

          <section className="flex items-start gap-2.5 rounded-[20px] bg-[#E8F3FF] px-4 py-3.5">
            <Sparkles
              className="mt-0.5 h-4 w-4 shrink-0 text-[#0064FF]"
              aria-hidden="true"
            />
            <div className="space-y-1.5">
              <p className="text-[13px] font-medium leading-relaxed text-[#004491]">
                {plan.reason}
              </p>
              {plan.safetyBadges.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {plan.safetyBadges.map((badge) => (
                    <span
                      key={badge}
                      className="rounded-full bg-white/80 px-2.5 py-0.5 text-[11px] font-bold text-[#0064FF]"
                    >
                      {badge}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </section>

          {exercises.map((ex, exIdx) => {
            const isExpanded = expandedIndex === exIdx;
            const doneCount = ex.sets.filter((s) => s.completed).length;
            return (
              <section
                key={ex.exerciseId}
                aria-label={ex.name}
                className="rounded-[20px] border border-[#E5E8EB]/80 bg-white p-4 shadow-[0_2px_10px_rgba(25,31,40,0.03)]"
              >
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() => {
                    triggerHapticLight();
                    updateDraft((prev) => ({
                      ...prev,
                      expandedIndex: isExpanded ? -1 : exIdx,
                    }));
                  }}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 text-left"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-[16px] font-bold text-[#191F28]">
                        {ex.name}
                      </h2>
                      <span className="rounded-full bg-[#F2F4F6] px-2 py-0.5 text-[11px] font-bold text-[#6B7684] tabular-nums">
                        {doneCount}/{ex.sets.length} 완료
                      </span>
                    </div>
                    <span className="inline-flex items-center rounded-full bg-[#E8F3FF] px-2.5 py-0.5 text-[11px] font-bold text-[#0064FF] tabular-nums">
                      {ex.sets.length}세트 {ex.repsRange} RIR {ex.targetRir}
                    </span>
                  </div>
                  {isExpanded ? (
                    <ChevronUp
                      className="h-5 w-5 shrink-0 text-[#6B7684]"
                      aria-hidden="true"
                    />
                  ) : (
                    <ChevronDown
                      className="h-5 w-5 shrink-0 text-[#6B7684]"
                      aria-hidden="true"
                    />
                  )}
                </button>

                {isExpanded ? (
                  <div className="mt-4 space-y-2.5">
                    <div className="grid grid-cols-[36px_1fr_1fr_44px] items-center px-1 text-center text-[11px] font-semibold text-[#6B7684]">
                      <span>세트</span>
                      <span>무게 (kg)</span>
                      <span>횟수</span>
                      <span>완료</span>
                    </div>

                    {ex.sets.map((setRow, setIdx) => (
                      <div
                        key={setRow.setNumber}
                        className={`grid grid-cols-[36px_1fr_1fr_44px] items-center gap-2 rounded-[14px] px-2 py-2 transition-colors ${
                          setRow.completed
                            ? 'bg-[#E8F8F0]/70'
                            : 'border border-[#E5E8EB] bg-[#F8FAFC]'
                        }`}
                      >
                        <span className="text-center text-[13px] font-bold text-[#4E5968] tabular-nums">
                          {setRow.setNumber}
                        </span>
                        <input
                          type="number"
                          min={0}
                          step="0.5"
                          inputMode="decimal"
                          aria-label={`${ex.name} ${setRow.setNumber}세트 무게`}
                          value={setRow.weightKg}
                          onChange={(e) =>
                            handleUpdateSet(
                              exIdx,
                              setIdx,
                              'weightKg',
                              e.target.value,
                            )
                          }
                          className="min-h-9 w-full rounded-[10px] border border-[#E5E8EB] bg-white px-2 text-center text-[14px] font-bold text-[#191F28] tabular-nums focus:border-[#0064FF] focus:outline-none"
                        />
                        <input
                          type="number"
                          min={0}
                          step={1}
                          inputMode="numeric"
                          aria-label={`${ex.name} ${setRow.setNumber}세트 횟수`}
                          value={setRow.reps}
                          onChange={(e) =>
                            handleUpdateSet(
                              exIdx,
                              setIdx,
                              'reps',
                              e.target.value,
                            )
                          }
                          className="min-h-9 w-full rounded-[10px] border border-[#E5E8EB] bg-white px-2 text-center text-[14px] font-bold text-[#191F28] tabular-nums focus:border-[#0064FF] focus:outline-none"
                        />
                        <div className="flex justify-center">
                          <button
                            type="button"
                            aria-pressed={setRow.completed}
                            aria-label={`${ex.name} ${setRow.setNumber}세트 완료`}
                            onClick={() =>
                              handleToggleSetComplete(exIdx, setIdx)
                            }
                            className={`inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full transition-colors active:scale-95 ${
                              setRow.completed
                                ? 'bg-[#0064FF] text-white'
                                : 'border-2 border-[#0064FF] bg-white text-transparent hover:bg-[#E8F3FF]'
                            }`}
                          >
                            <Check className="h-4 w-4" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    ))}

                    <div className="flex items-center justify-between gap-2 border-t border-[#F2F4F6] pt-2.5">
                      <button
                        type="button"
                        onClick={() => handleAddSet(exIdx)}
                        className="cursor-pointer whitespace-nowrap py-1 text-[13px] font-bold text-[#0064FF] hover:opacity-80"
                      >
                        + 세트 추가
                      </button>
                      <button
                        type="button"
                        disabled={isSwapPending}
                        onClick={() => void handleRequestAiSwap(ex.name)}
                        className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap py-1 text-[13px] font-semibold text-[#6B7684] hover:text-[#191F28] disabled:cursor-not-allowed disabled:opacity-70"
                      >
                        {isSwapPending ? (
                          <>
                            <Loader2
                              className="h-3.5 w-3.5 shrink-0 animate-spin text-[#0064FF]"
                              aria-hidden="true"
                            />
                            <span className="text-[#0064FF] tabular-nums">
                              AI 종목 추천 중 ({swapElapsed}초)
                            </span>
                          </>
                        ) : (
                          <span>AI로 다른 종목 추천받기</span>
                        )}
                      </button>
                    </div>
                  </div>
                ) : null}
              </section>
            );
          })}

          {isAddingExercise ? (
            <div className="space-y-3 rounded-[20px] bg-white p-4 shadow-[0_2px_10px_rgba(25,31,40,0.04)]">
              <h3 className="text-[15px] font-bold text-[#191F28]">
                종목 직접 추가
              </h3>
              <input
                type="text"
                value={newExName}
                onChange={(e) => setNewExName(e.target.value)}
                placeholder="종목 이름 (예: 케이블 로우)"
                aria-label="새 종목 이름"
                className="min-h-11 w-full rounded-[12px] bg-[#F2F4F6] px-3.5 text-[14px] font-semibold text-[#191F28]"
              />
              <div className="grid grid-cols-3 gap-2 tabular-nums">
                <label className="space-y-1 text-[11px] font-semibold text-[#6B7684]">
                  <span>세트</span>
                  <input
                    type="number"
                    min={1}
                    value={newExSets}
                    onChange={(e) => setNewExSets(e.target.value)}
                    className="min-h-10 w-full rounded-[10px] bg-[#F2F4F6] px-2.5 text-center text-[14px] font-bold text-[#191F28]"
                  />
                </label>
                <label className="space-y-1 text-[11px] font-semibold text-[#6B7684]">
                  <span>횟수</span>
                  <input
                    type="number"
                    min={1}
                    value={newExReps}
                    onChange={(e) => setNewExReps(e.target.value)}
                    className="min-h-10 w-full rounded-[10px] bg-[#F2F4F6] px-2.5 text-center text-[14px] font-bold text-[#191F28]"
                  />
                </label>
                <label className="space-y-1 text-[11px] font-semibold text-[#6B7684]">
                  <span>무게 (kg)</span>
                  <input
                    type="number"
                    min={0}
                    value={newExWeight}
                    onChange={(e) => setNewExWeight(e.target.value)}
                    className="min-h-10 w-full rounded-[10px] bg-[#F2F4F6] px-2.5 text-center text-[14px] font-bold text-[#191F28]"
                  />
                </label>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setIsAddingExercise(false)}
                  className="min-h-11 flex-1 cursor-pointer rounded-[12px] bg-[#F2F4F6] text-[14px] font-bold text-[#6B7684]"
                >
                  취소
                </button>
                <button
                  type="button"
                  onClick={handleAddCustomExercise}
                  className="min-h-11 flex-1 cursor-pointer rounded-[12px] bg-[#0064FF] text-[14px] font-bold text-white"
                >
                  추가하기
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                triggerHapticLight();
                setIsAddingExercise(true);
              }}
              className="flex min-h-12 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[16px] border border-dashed border-[#C1C6D6] bg-white/70 px-4 text-[14px] font-bold text-[#4E5968] transition-colors hover:bg-white hover:text-[#0064FF]"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>종목 직접 추가</span>
            </button>
          )}
        </div>
      </OverlayScrollArea>

      <div
        aria-label="운동 하단 액션 바"
        className="fixed inset-x-0 bottom-0 z-40 bg-gradient-to-t from-[#F2F4F6] via-[#F2F4F6]/95 to-transparent px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] lg:right-[var(--liftlog-chat-sidebar-width,380px)]"
      >
        <div className="mx-auto w-full max-w-lg space-y-2.5">
          {restSecondsLeft > 0 ? (
            <div
              role="region"
              aria-label="휴식 타이머"
              className="flex items-center justify-between gap-2 rounded-full bg-[#2D3133] px-4 py-2.5 text-white shadow-sm"
            >
              <div className="flex items-center gap-2">
                <Timer
                  className="h-4 w-4 text-[#ACC7FF]"
                  aria-hidden="true"
                />
                <span className="whitespace-nowrap text-[13px] font-semibold">
                  휴식 타이머
                </span>
                <span className="text-[15px] font-bold tabular-nums">
                  {formatClock(restSecondsLeft)}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    triggerHapticLight();
                    const now = Date.now();
                    setNowMs(now);
                    updateDraft((prev) => ({
                      ...prev,
                      restTargetEndTimeMs:
                        prev.restTargetEndTimeMs !== null
                          ? Math.max(prev.restTargetEndTimeMs, now) + 30_000
                          : now + 30_000,
                    }));
                  }}
                  className="cursor-pointer whitespace-nowrap rounded-full bg-white/15 px-2.5 py-1 text-[12px] font-bold text-white transition-colors hover:bg-white/25"
                >
                  +30초
                </button>
                <button
                  type="button"
                  onClick={() => {
                    triggerHapticLight();
                    updateDraft((prev) => ({
                      ...prev,
                      restTargetEndTimeMs: null,
                    }));
                  }}
                  className="cursor-pointer whitespace-nowrap rounded-full px-2.5 py-1 text-[12px] font-semibold text-white/80 transition-colors hover:bg-white/15"
                >
                  건너뛰기
                </button>
              </div>
            </div>
          ) : null}

          <button
            type="button"
            onClick={handleFinishWorkout}
            className="flex min-h-[52px] w-full cursor-pointer items-center justify-center whitespace-nowrap rounded-[16px] bg-[#0064FF] px-5 text-[15px] font-bold text-white transition-colors hover:bg-[#1B64DA] active:scale-[0.98]"
          >
            운동 완료하고 AI 피드백 받기
          </button>
        </div>
      </div>
    </div>
  );
}
