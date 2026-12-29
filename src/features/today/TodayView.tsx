import type { DailyWorkoutPlan, MealSlot } from '@liftlog/sync-protocol';
import {
  ArrowUp,
  CheckCircle2,
  Dumbbell,
  Loader2,
  Plus,
  Settings,
  Sparkles,
  UtensilsCrossed,
} from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import {
  BottomSheet,
  FullHeightPage,
  OverlayScrollArea,
  SparklineChart,
  triggerHapticLight,
  triggerHapticSuccess,
} from '../../components/ui';
import { CYCLE_PHASE_META, getMesocycleProgress } from '../../domain/mesocycle';
import { useIsDesktop } from '../../hooks/useIsDesktop';
import { getLocalTodayIso, useWorkoutStore } from '../../store/workout-store';
import { A2UISurfaceSlot } from '../a2ui';
import {
  CycleConsultView,
  cancelAiGenerationTask,
  formatCompletedExerciseSetsSummary,
  nextMonotonicIsoTimestamp,
  persistV3EntityToLocalHub,
  requestGenerateTodayPlans,
  sendCoachChatMessage,
  useAiGenerationStore,
  useElapsedSeconds,
} from '../coach';
import {
  MEAL_SLOT_STATUS_LABELS,
  MealAdjustSheet,
  findActiveMealSlotId,
  formatSlotItemsSummary,
  sortMealSlots,
  sumSlotItems,
  summarizeMealTimeline,
  toggleMealSlotCompleted,
} from '../diet';
export interface TodayViewProps {
  onOpenSettings: () => void;
  onNavigateCoach?: () => void;
  onNavigateDiet?: () => void;
  onStartWorkout?: (plan: DailyWorkoutPlan) => void;
  hasActiveWorkoutDraft?: boolean;
  isWorkoutOverlayActive?: boolean;
}

const WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'] as const;

function formatTodayHeading(dateISO: string): string {
  const [y, m, d] = dateISO.split('-').map(Number);
  if (!y || !m || !d) return dateISO;
  const dt = new Date(y, m - 1, d);
  const weekday = WEEKDAY_KO[dt.getDay()] ?? '';
  return `${m}월 ${d}일 ${weekday}요일`;
}

export function TodayView({
  onOpenSettings,
  onNavigateCoach,
  onNavigateDiet,
  onStartWorkout,
  hasActiveWorkoutDraft = false,
  isWorkoutOverlayActive = false,
}: TodayViewProps) {
  const dailyWorkoutPlans = useWorkoutStore((s) => s.dailyWorkoutPlans);
  const dailyMealTimelines = useWorkoutStore((s) => s.dailyMealTimelines);
  const dietProfile = useWorkoutStore((s) => s.dietProfile);
  const activeCycle = useWorkoutStore((s) => s.activeCycle);
  const bodyCheckInLogs = useWorkoutStore((s) => s.bodyCheckInLogs);
  const weightLogs = useWorkoutStore((s) => s.weightLogs);
  const upsertDailyWorkoutPlan = useWorkoutStore(
    (s) => s.upsertDailyWorkoutPlan,
  );
  const upsertDailyMealTimeline = useWorkoutStore(
    (s) => s.upsertDailyMealTimeline,
  );

  const isDesktop = useIsDesktop();
  const todayISO = getLocalTodayIso();
  const todayWorkoutPlan = dailyWorkoutPlans[todayISO] ?? null;
  const todayMealTimeline = dailyMealTimelines[todayISO] ?? null;

  const workoutTask = useAiGenerationStore((s) => s.workout);
  const mealTask = useAiGenerationStore((s) => s.meal);
  const isGeneratingWorkout = Boolean(workoutTask?.active);
  const isGeneratingMeal = Boolean(mealTask?.active);
  const workoutElapsed = useElapsedSeconds(
    isGeneratingWorkout && workoutTask ? workoutTask.startedAtMs : null,
  );
  const mealElapsed = useElapsedSeconds(
    isGeneratingMeal && mealTask ? mealTask.startedAtMs : null,
  );

  const [quickPrompt, setQuickPrompt] = useState('');
  const [isSendingQuickPrompt, setIsSendingQuickPrompt] = useState(false);
  const [isCycleConsultOpen, setIsCycleConsultOpen] = useState(false);

  const [mealAdjustState, setMealAdjustState] = useState<{
    open: boolean;
    slot: MealSlot | null;
    defaultTab: 'ai' | 'manual';
  }>({ open: false, slot: null, defaultTab: 'ai' });

  const [isAddWorkoutOpen, setIsAddWorkoutOpen] = useState(false);
  const [manualTitle, setManualTitle] = useState('오늘의 맞춤 운동');
  const [manualExerciseName, setManualExerciseName] = useState(
    '인클라인 덤벨 프레스',
  );
  const [manualSets, setManualSets] = useState('3');
  const [manualReps, setManualReps] = useState('10회');
  const [manualWeight, setManualWeight] = useState('24');

  const cycleBadgeText = useMemo(() => {
    if (!activeCycle) return '사이클 설정';
    const progress = getMesocycleProgress(activeCycle, todayISO);
    return `${CYCLE_PHASE_META[activeCycle.phase].label} ${progress.currentWeek}주차`;
  }, [activeCycle, todayISO]);

  const mealSummary = useMemo(
    () =>
      todayMealTimeline ? summarizeMealTimeline(todayMealTimeline) : null,
    [todayMealTimeline],
  );
  const sortedSlots = useMemo(
    () => (todayMealTimeline ? sortMealSlots(todayMealTimeline.slots) : []),
    [todayMealTimeline],
  );
  const activeSlotId = useMemo(
    () =>
      todayMealTimeline ? findActiveMealSlotId(todayMealTimeline.slots) : null,
    [todayMealTimeline],
  );

  const weightTrendPoints = useMemo(() => {
    return Object.values(bodyCheckInLogs)
      .filter((log) => typeof log.bodyCheckIn?.weightKg === 'number')
      .sort((a, b) => a.dateISO.localeCompare(b.dateISO))
      .slice(-7)
      .map((log) => ({
        label: log.dateISO.slice(5),
        value: log.bodyCheckIn!.weightKg!,
      }));
  }, [bodyCheckInLogs]);

  const latestCompletedWorkout = useMemo(() => {
    if (weightLogs.length === 0) return null;
    const sorted = [...weightLogs].sort((a, b) =>
      b.dateISO.localeCompare(a.dateISO),
    );
    return sorted[0] ?? null;
  }, [weightLogs]);

  const todayCompletedWorkouts = useMemo(
    () => weightLogs.filter((log) => log.dateISO === todayISO),
    [weightLogs, todayISO],
  );

  const todayCompletedSummary = useMemo(() => {
    if (todayCompletedWorkouts.length === 0) return null;
    const exercises = todayCompletedWorkouts.flatMap((log) =>
      log.exercises.map((ex, idx) => ({
        key: `${log.id}-${ex.exerciseId}-${idx}`,
        name: ex.alternativeName ?? ex.exerciseName,
        sets: ex.sets.filter((s) => s.completed),
        note: ex.note,
      })),
    );
    const totalSets = exercises.reduce((sum, ex) => sum + ex.sets.length, 0);
    const totalVolumeKg = Math.round(
      exercises.reduce(
        (sum, ex) =>
          sum + ex.sets.reduce((acc, s) => acc + s.weightKg * s.actualReps, 0),
        0,
      ),
    );
    const totalDuration = todayCompletedWorkouts.reduce(
      (sum, log) => sum + (log.durationMinutes ?? 0),
      0,
    );
    const titles = todayCompletedWorkouts
      .map((log) => log.title.trim())
      .filter(Boolean);
    const combinedTitle =
      titles.length > 0 ? titles.join(' + ') : '오늘 완료한 운동';
    const notes = todayCompletedWorkouts
      .map((log) => log.note?.trim())
      .filter((n): n is string => Boolean(n));
    const hasPt = todayCompletedWorkouts.some(
      (log) => log.sessionKind === 'pt',
    );
    return {
      title: combinedTitle,
      hasPt,
      exerciseCount: exercises.length,
      setCount: totalSets,
      totalVolumeKg,
      totalDuration,
      note: notes.join(' / '),
      exercises,
    };
  }, [todayCompletedWorkouts]);

  const recentJointSummary = useMemo(() => {
    const logs = Object.values(bodyCheckInLogs)
      .sort((a, b) => b.dateISO.localeCompare(a.dateISO))
      .slice(0, 7);
    let maxPain = 0;
    let maxAreaLabel = '';
    const areaLabels: Record<string, string> = {
      knee: '무릎',
      lower_back: '허리',
      shoulder: '어깨',
      elbow: '팔꿈치',
      wrist: '손목',
      hip: '고관절',
    };
    for (const log of logs) {
      for (const entry of log.jointPain) {
        if (entry.score > maxPain) {
          maxPain = entry.score;
          maxAreaLabel = areaLabels[entry.area] ?? entry.area;
        }
      }
    }
    return maxPain > 0 ? `${maxAreaLabel} NRS ${maxPain}` : '통증 없음 (안전)';
  }, [bodyCheckInLogs]);

  const handleQuickPromptSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = quickPrompt.trim();
    if (!trimmed || isSendingQuickPrompt) return;
    triggerHapticLight();
    setIsSendingQuickPrompt(true);
    try {
      const sent = await sendCoachChatMessage({ text: trimmed, dateISO: todayISO });
      if (!sent) {
        return;
      }
      setQuickPrompt('');
      toast.success('AI 코치에게 요청을 보냈어요');
      if (!isDesktop) {
        onNavigateCoach?.();
      }
    } finally {
      setIsSendingQuickPrompt(false);
    }
  };

  const handleGenerateWorkout = async () => {
    triggerHapticLight();
    const res = await requestGenerateTodayPlans('workout', todayISO);
    if (res.ok && res.mode === 'chat_fallback' && !isDesktop) {
      onNavigateCoach?.();
    }
  };

  const handleGenerateMeal = async () => {
    triggerHapticLight();
    const res = await requestGenerateTodayPlans('meal', todayISO);
    if (res.ok && res.mode === 'chat_fallback' && !isDesktop) {
      onNavigateCoach?.();
    }
  };

  const handleToggleMealDone = (slot: MealSlot) => {
    if (!todayMealTimeline) return;
    const next = toggleMealSlotCompleted(todayMealTimeline, slot.slotId);
    const saved = upsertDailyMealTimeline(next);
    if (saved) {
      persistV3EntityToLocalHub(
        'daily_meal_timeline',
        saved.dateISO,
        saved,
        saved.updatedAt,
      );
      triggerHapticSuccess();
      const nowDone = slot.status !== 'completed';
      toast.success(
        nowDone
          ? `${slot.timeHHMM} ${slot.label} 먹었어요 기록 완료`
          : `${slot.timeHHMM} ${slot.label} 완료를 취소했어요`,
      );
    }
  };

  const handleCreateManualWorkout = () => {
    const cleanTitle = manualTitle.trim() || '오늘의 운동';
    const cleanEx = manualExerciseName.trim();
    if (!cleanEx) {
      toast.error('종목 이름을 입력해 주세요');
      return;
    }
    const setsCount = Math.max(1, Math.min(12, Math.round(Number(manualSets) || 3)));
    const weightVal = Math.max(0, Number(manualWeight) || 0);

    const newPlan: DailyWorkoutPlan = {
      dateISO: todayISO,
      revision: (todayWorkoutPlan?.revision ?? 0) + 1,
      title: cleanTitle,
      focusSummary: `${cleanEx} 중심으로 직접 구성한 루틴이에요`,
      estimatedMinutes: 40,
      safetyBadges: [],
      generatedBy: 'user',
      generatedAt: nextMonotonicIsoTimestamp(todayWorkoutPlan?.generatedAt),
      reason: '사용자가 오늘의 운동을 직접 구성했어요',
      exercises: [
        {
          exerciseId: `user_${Date.now()}`,
          name: cleanEx,
          muscleGroup: 'custom',
          sets: setsCount,
          repsRange: manualReps.trim() || '10회',
          targetRir: 2,
          ...(weightVal > 0 ? { suggestedWeightKg: weightVal } : {}),
          restSeconds: 90,
          alternatives: [],
        },
      ],
    };

    const saved = upsertDailyWorkoutPlan(newPlan);
    if (saved) {
      persistV3EntityToLocalHub(
        'daily_workout_plan',
        saved.dateISO,
        saved,
        saved.generatedAt,
      );
      triggerHapticSuccess();
      toast.success('오늘의 운동을 추가했어요');
      setIsAddWorkoutOpen(false);
    } else {
      toast.error('운동 계획을 저장하지 못했어요');
    }
  };

  return (
    <>
      <FullHeightPage
        hasFloatingBottomBar
        header={
          <header className="flex items-start justify-between gap-3">
            <div className="space-y-1.5">
              <h1 className="text-[22px] font-bold tracking-tight text-[#191F28] lg:text-[26px]">
                {formatTodayHeading(todayISO)}
              </h1>
              <button
                type="button"
                onClick={() => {
                  triggerHapticLight();
                  setIsCycleConsultOpen(true);
                }}
                className="inline-flex cursor-pointer items-center whitespace-nowrap rounded-full bg-[#E8F3FF] px-3 py-1 text-[12px] font-bold text-[#0064FF] transition-colors hover:bg-[#D5E8FF]"
              >
                {cycleBadgeText}
              </button>
            </div>

            {isDesktop ? (
              <button
                type="button"
                disabled={isGeneratingWorkout}
                onClick={() => void handleGenerateWorkout()}
                className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[14px] bg-[#0064FF] px-4 text-[14px] font-bold text-white transition-colors hover:bg-[#1B64DA] disabled:cursor-not-allowed disabled:opacity-70"
              >
                {isGeneratingWorkout ? (
                  <>
                    <Loader2
                      className="h-4 w-4 shrink-0 animate-spin"
                      aria-hidden="true"
                    />
                    <span className="tabular-nums">
                      AI가 오늘 운동을 만들고 있어요 ({workoutElapsed}초)
                    </span>
                  </>
                ) : (
                  <>
                    <Sparkles className="h-4 w-4" aria-hidden="true" />
                    <span>오늘 운동 새로 생성</span>
                  </>
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenSettings}
                aria-label="설정 열기"
                className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-[#4E5968] shadow-[0_1px_2px_rgba(25,31,40,0.05)] transition-colors hover:bg-[#E5E8EB]/60"
              >
                <Settings className="h-5 w-5" aria-hidden="true" />
              </button>
            )}
          </header>
        }
      >

        <OverlayScrollArea
          orientation="vertical"
          className="lg:min-h-0 lg:flex-1"
          contentClassName="flex flex-col gap-4 lg:min-h-full lg:gap-5 @[640px]:h-full"
        >
          <A2UISurfaceSlot
            surfaceId="today_top"
            dateISO={todayISO}
            onSendChatIntent={(text) => {
              void sendCoachChatMessage({ text, dateISO: todayISO });
              if (!isDesktop) onNavigateCoach?.();
            }}
          />

          <div className="grid grid-cols-1 gap-4 @[640px]:min-h-0 @[640px]:flex-1 @[640px]:grid-cols-2 @[640px]:gap-5">
            {/* Hero Card 1: 오늘의 AI 운동 */}
            <section
              aria-label="오늘의 AI 운동"
              className="flex flex-col justify-between space-y-4 rounded-[20px] bg-white p-5 shadow-[0_2px_10px_rgba(25,31,40,0.04)] @[640px]:h-full @[640px]:min-h-0 @[640px]:gap-4 @[640px]:space-y-0"
            >
            {todayCompletedSummary ? (
              <>
                <div className="flex flex-col space-y-3 lg:min-h-0 lg:flex-1">
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#E8F8F0] px-2.5 py-1 text-[12px] font-bold text-[#03B26C]">
                        <CheckCircle2
                          className="h-3.5 w-3.5"
                          aria-hidden="true"
                        />
                        <span>오늘 운동 완료</span>
                      </span>
                      {todayCompletedSummary.hasPt ? (
                        <span className="inline-flex items-center rounded-full bg-[#E8F3FF] px-2.5 py-1 text-[11px] font-bold text-[#0064FF]">
                          PT
                        </span>
                      ) : null}
                    </div>
                    {todayCompletedSummary.totalDuration > 0 ? (
                      <span className="text-[12px] font-semibold text-[#6B7684] tabular-nums">
                        {todayCompletedSummary.totalDuration}분 완료
                      </span>
                    ) : null}
                  </div>

                  <div className="shrink-0 space-y-1">
                    <h2 className="text-[19px] font-bold tracking-tight text-[#191F28]">
                      {todayCompletedSummary.title}
                    </h2>
                    {todayCompletedSummary.note ? (
                      <p className="text-[13px] leading-relaxed text-[#6B7684]">
                        {todayCompletedSummary.note}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 flex-wrap gap-1.5 tabular-nums">
                    <span className="inline-flex items-center whitespace-nowrap rounded-full bg-[#F2F4F6] px-3 py-1 text-[12px] font-bold text-[#191F28]">
                      {todayCompletedSummary.exerciseCount}개 종목
                    </span>
                    <span className="inline-flex items-center whitespace-nowrap rounded-full bg-[#F2F4F6] px-3 py-1 text-[12px] font-bold text-[#191F28]">
                      {todayCompletedSummary.setCount}세트
                    </span>
                    <span className="inline-flex items-center whitespace-nowrap rounded-full bg-[#E8F3FF] px-3 py-1 text-[12px] font-bold text-[#0064FF]">
                      총 볼륨 {todayCompletedSummary.totalVolumeKg.toLocaleString()} kg
                    </span>
                  </div>

                  {todayCompletedSummary.exercises.length > 0 ? (
                    <OverlayScrollArea
                      orientation="vertical"
                      className="@[640px]:min-h-0 @[640px]:flex-1"
                    >
                      <ul className="divide-y divide-[#F2F4F6] rounded-[14px] bg-[#F8FAFC] px-3.5 py-1 text-[13px]">
                        {todayCompletedSummary.exercises.map((ex) => (
                          <li key={ex.key} className="space-y-0.5 py-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate font-semibold text-[#191F28]">
                                {ex.name}
                              </span>
                              <span className="shrink-0 whitespace-nowrap text-[12px] font-bold text-[#4E5968] tabular-nums">
                                {ex.sets.length}세트
                              </span>
                            </div>
                            <p className="break-words text-[12px] font-medium text-[#6B7684] tabular-nums">
                              {formatCompletedExerciseSetsSummary(ex.sets)}
                            </p>
                          </li>
                        ))}
                      </ul>
                    </OverlayScrollArea>
                  ) : null}
                </div>

                <div className="shrink-0 space-y-2 pt-1">
                  {todayWorkoutPlan ? (
                    <button
                      type="button"
                      onClick={() => {
                        triggerHapticSuccess();
                        onStartWorkout?.(todayWorkoutPlan);
                      }}
                      className="flex min-h-11 w-full cursor-pointer items-center justify-center whitespace-nowrap rounded-[14px] bg-[#E8F3FF] px-4 text-[14px] font-bold text-[#0064FF] transition-colors hover:bg-[#D5E8FF]"
                    >
                      {hasActiveWorkoutDraft
                        ? '진행 중인 운동 이어하기'
                        : '추가 운동 시작하기'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    disabled={isGeneratingWorkout}
                    onClick={() => void handleGenerateWorkout()}
                    className="flex min-h-10 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[12px] bg-[#F2F4F6] px-4 text-[13px] font-bold text-[#4E5968] transition-colors hover:bg-[#E5E8EB] hover:text-[#191F28] disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isGeneratingWorkout ? (
                      <>
                        <Loader2
                          className="h-3.5 w-3.5 shrink-0 animate-spin text-[#0064FF]"
                          aria-hidden="true"
                        />
                        <span className="text-[#0064FF] tabular-nums">
                          AI가 오늘 운동을 만들고 있어요 ({workoutElapsed}초)
                        </span>
                      </>
                    ) : (
                      <span>AI와 추가 운동 짜기</span>
                    )}
                  </button>
                </div>
              </>
            ) : todayWorkoutPlan ? (
              <>
                <div className="flex flex-col space-y-3 lg:min-h-0 lg:flex-1">
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Dumbbell
                      className="h-4 w-4 text-[#0064FF]"
                      aria-hidden="true"
                    />
                    <span className="text-[13px] font-bold text-[#0064FF]">
                      오늘의 AI 운동
                    </span>
                  </div>

                  {isGeneratingWorkout ? (
                    <div
                      role="status"
                      aria-live="polite"
                      className="shrink-0 space-y-2.5 rounded-[16px] bg-[#E8F3FF] p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-[13px] font-bold text-[#0064FF]">
                        <div className="flex min-w-0 items-center gap-2">
                          <Loader2
                            className="h-4 w-4 shrink-0 animate-spin"
                            aria-hidden="true"
                          />
                          <span className="truncate tabular-nums">
                            {workoutTask?.message ?? 'AI가 오늘 운동을 만들고 있어요'} (
                            {workoutElapsed}초)
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => cancelAiGenerationTask('workout')}
                          className="shrink-0 cursor-pointer whitespace-nowrap rounded-full bg-white/80 px-2.5 py-0.5 text-[11px] font-bold text-[#4E5968] transition-colors hover:bg-white hover:text-[#191F28]"
                        >
                          취소
                        </button>
                      </div>
                      <div aria-hidden="true" className="space-y-2">
                        <div className="h-3 w-3/4 animate-pulse rounded-full bg-[#0064FF]/15" />
                        <div className="h-3 w-1/2 animate-pulse rounded-full bg-[#0064FF]/10" />
                      </div>
                    </div>
                  ) : null}

                  <div className="shrink-0 space-y-1">
                    <h2 className="text-[19px] font-bold tracking-tight text-[#191F28]">
                      {todayWorkoutPlan.title}
                    </h2>
                    <p className="text-[14px] leading-relaxed text-[#6B7684]">
                      {todayWorkoutPlan.focusSummary}
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap gap-1.5">
                    <span className="inline-flex items-center whitespace-nowrap rounded-full bg-[#E8F3FF] px-3 py-1 text-[12px] font-bold text-[#0064FF] tabular-nums">
                      예상 {todayWorkoutPlan.estimatedMinutes}분
                    </span>
                    <span className="inline-flex items-center whitespace-nowrap rounded-full bg-[#F2F4F6] px-3 py-1 text-[12px] font-semibold text-[#4E5968] tabular-nums">
                      {todayWorkoutPlan.exercises.length}개 종목
                    </span>
                    {todayWorkoutPlan.safetyBadges.map((badge) => (
                      <span
                        key={badge}
                        className="inline-flex items-center whitespace-nowrap rounded-full bg-[#E8F3FF] px-3 py-1 text-[12px] font-bold text-[#0064FF]"
                      >
                        {badge}
                      </span>
                    ))}
                  </div>

                  {todayWorkoutPlan.exercises.length > 0 ? (
                    <OverlayScrollArea
                      orientation="vertical"
                      className="@[640px]:min-h-0 @[640px]:flex-1"
                    >
                      <ul className="divide-y divide-[#F2F4F6] rounded-[14px] bg-[#F8FAFC] px-3.5 py-1 text-[13px]">
                        {todayWorkoutPlan.exercises.map((ex) => (
                          <li
                            key={ex.exerciseId}
                            className="flex items-center justify-between gap-2 py-2"
                          >
                            <span className="truncate font-semibold text-[#191F28]">
                              {ex.name}
                            </span>
                            <span className="shrink-0 whitespace-nowrap text-[12px] font-medium text-[#6B7684] tabular-nums">
                              {ex.suggestedWeightKg
                                ? `${ex.suggestedWeightKg}kg `
                                : ''}
                              {ex.sets}세트 {ex.repsRange}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </OverlayScrollArea>
                  ) : null}
                </div>

                <div className="shrink-0 space-y-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      triggerHapticSuccess();
                      onStartWorkout?.(todayWorkoutPlan);
                    }}
                    className="flex min-h-12 w-full cursor-pointer items-center justify-center whitespace-nowrap rounded-[14px] bg-[#0064FF] px-4 text-[15px] font-bold text-white transition-colors hover:bg-[#1B64DA] active:scale-[0.98]"
                  >
                    {hasActiveWorkoutDraft
                      ? '진행 중인 운동 이어하기'
                      : '오늘 운동 시작하기'}
                  </button>
                  <button
                    type="button"
                    disabled={isGeneratingWorkout}
                    onClick={() => void handleGenerateWorkout()}
                    className="flex min-h-10 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[12px] bg-transparent px-4 text-[13px] font-bold text-[#6B7684] transition-colors hover:bg-[#F2F4F6] hover:text-[#191F28] disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isGeneratingWorkout ? (
                      <>
                        <Loader2
                          className="h-3.5 w-3.5 shrink-0 animate-spin text-[#0064FF]"
                          aria-hidden="true"
                        />
                        <span className="text-[#0064FF] tabular-nums">
                          AI가 오늘 운동을 만들고 있어요 ({workoutElapsed}초)
                        </span>
                      </>
                    ) : (
                      <span>AI와 다시 짜기</span>
                    )}
                  </button>
                </div>
              </>
            ) : (
              <div className="flex flex-1 flex-col justify-between gap-4">
                <div className="space-y-3">
                  <div className="flex items-center gap-1.5">
                    <Dumbbell
                      className="h-4 w-4 text-[#0064FF]"
                      aria-hidden="true"
                    />
                    <span className="text-[13px] font-bold text-[#0064FF]">
                      오늘의 AI 운동
                    </span>
                  </div>
                  {isGeneratingWorkout ? (
                    <div
                      role="status"
                      aria-live="polite"
                      className="space-y-2.5 rounded-[16px] bg-[#E8F3FF] p-4"
                    >
                      <div className="flex items-center justify-between gap-2 text-[14px] font-bold text-[#0064FF]">
                        <div className="flex min-w-0 items-center gap-2">
                          <Loader2
                            className="h-4 w-4 shrink-0 animate-spin"
                            aria-hidden="true"
                          />
                          <span className="truncate tabular-nums">
                            {workoutTask?.message ?? 'AI가 오늘 운동을 만들고 있어요'} (
                            {workoutElapsed}초)
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => cancelAiGenerationTask('workout')}
                          className="shrink-0 cursor-pointer whitespace-nowrap rounded-full bg-white/80 px-2.5 py-0.5 text-[11px] font-bold text-[#4E5968] transition-colors hover:bg-white hover:text-[#191F28]"
                        >
                          취소
                        </button>
                      </div>
                      <p className="text-[12px] font-medium text-[#4E5968]">
                        컨디션과 최근 기록을 반영해 맞춤 루틴을 구성하고 있어요
                      </p>
                      <div aria-hidden="true" className="space-y-2 pt-1">
                        <div className="h-3.5 w-4/5 animate-pulse rounded-full bg-[#0064FF]/15" />
                        <div className="h-3.5 w-3/5 animate-pulse rounded-full bg-[#0064FF]/10" />
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <h2 className="text-[18px] font-bold text-[#191F28]">
                        아직 오늘 운동이 준비되지 않았어요
                      </h2>
                      <p className="text-[14px] leading-relaxed text-[#6B7684]">
                        현재 컨디션과 최근 관절 상태를 반영해 AI 코치가 오늘 루틴을 바로 만들어 드려요.
                      </p>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5 rounded-[16px] bg-[#F8FAFC] p-3.5">
                  <div className="space-y-0.5">
                    <p className="text-[11px] font-semibold text-[#6B7684]">
                      누적 운동 기록
                    </p>
                    <p className="truncate text-[13px] font-bold text-[#191F28] tabular-nums">
                      {weightLogs.length > 0
                        ? `총 ${weightLogs.length}회 완료`
                        : '첫 운동 준비 중'}
                    </p>
                  </div>
                  <div className="space-y-0.5">
                    <p className="text-[11px] font-semibold text-[#6B7684]">
                      관절 컨디션
                    </p>
                    <p className="truncate text-[13px] font-bold text-[#0064FF]">
                      {recentJointSummary}
                    </p>
                  </div>
                  <div className="col-span-2 space-y-0.5 border-t border-[#E5E8EB]/70 pt-2">
                    <p className="text-[11px] font-semibold text-[#6B7684]">
                      최근 완료한 운동
                    </p>
                    <p className="truncate text-[13px] font-semibold text-[#4E5968] tabular-nums">
                      {latestCompletedWorkout
                        ? `${latestCompletedWorkout.dateISO} ${latestCompletedWorkout.title}`
                        : '아직 완료한 기록이 없어요'}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 flex-col gap-2">
                  <button
                    type="button"
                    disabled={isGeneratingWorkout}
                    onClick={() => void handleGenerateWorkout()}
                    className="flex min-h-12 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[14px] bg-[#0064FF] px-4 text-[15px] font-bold text-white transition-colors hover:bg-[#1B64DA] disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    {isGeneratingWorkout ? (
                      <>
                        <Loader2
                          className="h-4 w-4 shrink-0 animate-spin"
                          aria-hidden="true"
                        />
                        <span className="tabular-nums">
                          AI가 오늘 운동을 만들고 있어요 ({workoutElapsed}초)
                        </span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-4 w-4" aria-hidden="true" />
                        <span>AI로 오늘 운동 생성</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      triggerHapticLight();
                      setIsAddWorkoutOpen(true);
                    }}
                    className="flex min-h-11 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[14px] bg-[#F2F4F6] px-4 text-[14px] font-bold text-[#191F28] transition-colors hover:bg-[#E5E8EB]"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>직접 운동 추가</span>
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Hero Card 2: 오늘의 식단 시간표 */}
          <section
            aria-label="오늘의 식단 시간표"
            className="flex flex-col justify-between space-y-4 rounded-[20px] bg-white p-5 shadow-[0_2px_10px_rgba(25,31,40,0.04)] @[640px]:h-full @[640px]:min-h-0 @[640px]:gap-4 @[640px]:space-y-0"
          >
            {todayMealTimeline && mealSummary ? (
              <div className="flex flex-col space-y-4 lg:min-h-0 lg:flex-1">
                <div className="flex shrink-0 items-center justify-between gap-2">
                  <h2 className="text-[18px] font-bold text-[#191F28]">
                    오늘의 식단 시간표
                  </h2>
                  {onNavigateDiet ? (
                    <button
                      type="button"
                      onClick={onNavigateDiet}
                      className="cursor-pointer whitespace-nowrap text-[12px] font-bold text-[#0064FF] hover:underline"
                    >
                      전체 보기
                    </button>
                  ) : null}
                </div>

                {isGeneratingMeal ? (
                  <div
                    role="status"
                    aria-live="polite"
                    className="shrink-0 space-y-2.5 rounded-[16px] bg-[#E8F3FF] p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-[13px] font-bold text-[#0064FF]">
                      <div className="flex min-w-0 items-center gap-2">
                        <Loader2
                          className="h-4 w-4 shrink-0 animate-spin"
                          aria-hidden="true"
                        />
                        <span className="truncate tabular-nums">
                          {mealTask?.message ?? 'AI가 식단 시간표를 만들고 있어요'} (
                          {mealElapsed}초)
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => cancelAiGenerationTask('meal')}
                        className="shrink-0 cursor-pointer whitespace-nowrap rounded-full bg-white/80 px-2.5 py-0.5 text-[11px] font-bold text-[#4E5968] transition-colors hover:bg-white hover:text-[#191F28]"
                      >
                        취소
                      </button>
                    </div>
                    <div aria-hidden="true" className="space-y-2">
                      <div className="h-3 w-3/4 animate-pulse rounded-full bg-[#0064FF]/15" />
                      <div className="h-3 w-1/2 animate-pulse rounded-full bg-[#0064FF]/10" />
                    </div>
                  </div>
                ) : null}

                <div className="shrink-0 space-y-3 rounded-[16px] bg-[#F2F4F6] p-4">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="whitespace-nowrap text-[13px] font-semibold text-[#6B7684]">
                      남은 열량
                    </span>
                    <span className="whitespace-nowrap text-[22px] font-bold tracking-tight text-[#191F28] tabular-nums">
                      {mealSummary.remaining.calories.toLocaleString()} kcal
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2.5">
                    {[
                      {
                        label: '탄수',
                        rem: mealSummary.remaining.carbsG,
                        pct: Math.min(
                          100,
                          Math.round(
                            (mealSummary.consumed.carbsG /
                              Math.max(1, todayMealTimeline.targetCarbsG)) *
                              100,
                          ),
                        ),
                      },
                      {
                        label: '단백질',
                        rem: mealSummary.remaining.proteinG,
                        pct: Math.min(
                          100,
                          Math.round(
                            (mealSummary.consumed.proteinG /
                              Math.max(1, todayMealTimeline.targetProteinG)) *
                              100,
                          ),
                        ),
                      },
                      {
                        label: '지방',
                        rem: mealSummary.remaining.fatG,
                        pct: Math.min(
                          100,
                          Math.round(
                            (mealSummary.consumed.fatG /
                              Math.max(1, todayMealTimeline.targetFatG)) *
                              100,
                          ),
                        ),
                      },
                    ].map((m) => (
                      <div key={m.label} className="space-y-1">
                        <div className="flex items-center justify-between gap-1 text-[11px] tabular-nums">
                          <span className="whitespace-nowrap font-medium text-[#6B7684]">
                            {m.label}
                          </span>
                          <span className="whitespace-nowrap font-bold text-[#191F28]">
                            {m.rem}g
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E8F3FF]">
                          <div
                            className="h-full rounded-full bg-[#0064FF]"
                            style={{ width: `${m.pct}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <OverlayScrollArea
                  orientation="vertical"
                  className="@[640px]:min-h-0 @[640px]:flex-1"
                  contentClassName="space-y-2.5"
                >
                  {sortedSlots.map((slot) => {
                    const totals = sumSlotItems(slot.items);
                    const isCompleted = slot.status === 'completed';
                    const isActive = slot.slotId === activeSlotId;

                    return (
                      <div
                        key={slot.slotId}
                        className={`space-y-2.5 rounded-[16px] p-3.5 ${
                          isActive
                            ? 'border border-[#0064FF] bg-[#E8F3FF]/30'
                            : 'border border-[#E5E8EB]/60 bg-[#F8FAFC]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`min-w-0 truncate text-[13px] font-bold tabular-nums ${
                              isActive ? 'text-[#0064FF]' : 'text-[#4E5968]'
                            }`}
                          >
                            {slot.timeHHMM} {slot.label}
                          </span>
                          <span
                            className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                              isCompleted
                                ? 'bg-[#E8F8F0] text-[#03B26C]'
                                : isActive
                                  ? 'bg-[#E8F3FF] text-[#0064FF]'
                                  : 'bg-[#F2F4F6] text-[#6B7684]'
                            }`}
                          >
                            {isCompleted ? (
                              <CheckCircle2
                                className="h-3 w-3"
                                aria-hidden="true"
                              />
                            ) : null}
                            <span>
                              {isActive && slot.status === 'upcoming'
                                ? '지금 식사'
                                : MEAL_SLOT_STATUS_LABELS[slot.status]}
                            </span>
                          </span>
                        </div>

                        <p className="text-[13px] leading-relaxed text-[#4E5968]">
                          {formatSlotItemsSummary(slot)}{' '}
                          {slot.status !== 'skipped' ? (
                            <span className="font-bold text-[#191F28] tabular-nums">
                              {totals.calories} kcal
                            </span>
                          ) : null}
                        </p>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            aria-pressed={isCompleted}
                            onClick={() => handleToggleMealDone(slot)}
                            className={`min-h-9 flex-1 cursor-pointer whitespace-nowrap rounded-[10px] px-3 text-[12px] font-bold transition-colors active:scale-[0.98] ${
                              isCompleted
                                ? 'bg-[#E8F8F0] text-[#03B26C]'
                                : 'bg-[#0064FF] text-white hover:bg-[#1B64DA]'
                            }`}
                          >
                            {isCompleted ? '먹었어요 완료' : '먹었어요'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              triggerHapticLight();
                              setMealAdjustState({
                                open: true,
                                slot,
                                defaultTab: 'ai',
                              });
                            }}
                            className="min-h-9 flex-1 cursor-pointer whitespace-nowrap rounded-[10px] border border-[#E5E8EB] bg-white px-3 text-[12px] font-bold text-[#0064FF] transition-colors hover:bg-[#E8F3FF]/50 active:scale-[0.98]"
                          >
                            조정하기
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </OverlayScrollArea>
              </div>
            ) : (
              <div className="flex flex-1 flex-col justify-between gap-4">
                <div className="space-y-3">
                  <div className="flex items-center gap-1.5">
                    <UtensilsCrossed
                      className="h-4 w-4 text-[#0064FF]"
                      aria-hidden="true"
                    />
                    <span className="text-[13px] font-bold text-[#0064FF]">
                      오늘의 식단 시간표
                    </span>
                  </div>
                  {isGeneratingMeal ? (
                    <div
                      role="status"
                      aria-live="polite"
                      className="space-y-2.5 rounded-[16px] bg-[#E8F3FF] p-4"
                    >
                      <div className="flex items-center justify-between gap-2 text-[14px] font-bold text-[#0064FF]">
                        <div className="flex min-w-0 items-center gap-2">
                          <Loader2
                            className="h-4 w-4 shrink-0 animate-spin"
                            aria-hidden="true"
                          />
                          <span className="truncate tabular-nums">
                            {mealTask?.message ?? 'AI가 식단 시간표를 만들고 있어요'} (
                            {mealElapsed}초)
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => cancelAiGenerationTask('meal')}
                          className="shrink-0 cursor-pointer whitespace-nowrap rounded-full bg-white/80 px-2.5 py-0.5 text-[11px] font-bold text-[#4E5968] transition-colors hover:bg-white hover:text-[#191F28]"
                        >
                          취소
                        </button>
                      </div>
                      <p className="text-[12px] font-medium text-[#4E5968]">
                        목표와 식사 패턴에 맞춰 시간대별 식단을 만들고 있어요
                      </p>
                      <div aria-hidden="true" className="space-y-2 pt-1">
                        <div className="h-3.5 w-4/5 animate-pulse rounded-full bg-[#0064FF]/15" />
                        <div className="h-3.5 w-3/5 animate-pulse rounded-full bg-[#0064FF]/10" />
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <h2 className="text-[18px] font-bold text-[#191F28]">
                        아직 오늘 식단 시간표가 없어요
                      </h2>
                      <p className="text-[14px] leading-relaxed text-[#6B7684]">
                        칼로리 계산이 어려워도 괜찮아요. 목표와 평소 식사 패턴을 말해주면 AI가 시간표를 짜드려요.
                      </p>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5 rounded-[16px] bg-[#F8FAFC] p-3.5">
                  <div className="space-y-0.5">
                    <p className="text-[11px] font-semibold text-[#6B7684]">
                      일일 목표 열량
                    </p>
                    <p className="truncate text-[13px] font-bold text-[#191F28] tabular-nums">
                      {dietProfile
                        ? `${Math.round(dietProfile.dailyCalories).toLocaleString()} kcal`
                        : 'AI 맞춤 계산 가능'}
                    </p>
                  </div>
                  <div className="space-y-0.5">
                    <p className="text-[11px] font-semibold text-[#6B7684]">
                      목표 탄단지
                    </p>
                    <p className="truncate text-[13px] font-bold text-[#0064FF] tabular-nums">
                      {dietProfile
                        ? `탄 ${Math.round(dietProfile.carbsG)}g 단 ${Math.round(dietProfile.proteinG)}g 지 ${Math.round(dietProfile.fatG)}g`
                        : '식사 패턴 기반 추천'}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 flex-col gap-2">
                  <button
                    type="button"
                    disabled={isGeneratingMeal}
                    onClick={() => void handleGenerateMeal()}
                    className="flex min-h-12 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[14px] bg-[#0064FF] px-4 text-[15px] font-bold text-white transition-colors hover:bg-[#1B64DA] disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    {isGeneratingMeal ? (
                      <>
                        <Loader2
                          className="h-4 w-4 shrink-0 animate-spin"
                          aria-hidden="true"
                        />
                        <span className="tabular-nums">
                          {mealTask?.message ?? 'AI가 식단 시간표를 만들고 있어요'} (
                          {mealElapsed}초)
                        </span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-4 w-4" aria-hidden="true" />
                        <span>AI와 식단 시간표 만들기</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      triggerHapticLight();
                      setMealAdjustState({
                        open: true,
                        slot: null,
                        defaultTab: 'manual',
                      });
                    }}
                    className="flex min-h-11 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[14px] bg-[#F2F4F6] px-4 text-[14px] font-bold text-[#191F28] transition-colors hover:bg-[#E5E8EB]"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>직접 슬롯 추가</span>
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>

        {isDesktop ? (
          <section
            aria-label="체중과 탄단지 준수 추세"
            className="shrink-0 space-y-3 rounded-[20px] bg-white p-5 shadow-[0_2px_10px_rgba(25,31,40,0.04)] lg:min-h-[148px]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[16px] font-bold text-[#191F28]">
                  체중과 탄단지 준수 추세
                </h2>
                <p className="mt-0.5 text-[12px] text-[#6B7684]">
                  최근 7일 신체 체크인 체중 흐름을 한눈에 확인해요
                </p>
              </div>
              {dietProfile ? (
                <span className="rounded-full bg-[#E8F3FF] px-3 py-1 text-[12px] font-bold text-[#0064FF] tabular-nums">
                  일일 목표 {Math.round(dietProfile.dailyCalories)} kcal
                </span>
              ) : null}
            </div>
            <SparklineChart
              data={weightTrendPoints}
              unit="kg"
              ariaLabel="최근 7일 체중 추세 차트"
              emptyLabel="신체 체크인에 체중을 기록하면 추세 차트가 표시돼요"
            />
          </section>
        ) : null}
        </OverlayScrollArea>
      </FullHeightPage>

      {!isDesktop && !isWorkoutOverlayActive ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] z-20 px-4">
          <div className="pointer-events-auto mx-auto max-w-md">
            <form
              onSubmit={(e) => void handleQuickPromptSubmit(e)}
              className="flex items-center gap-2 rounded-full border border-[#E5E8EB] bg-white py-1.5 pr-1.5 pl-4 shadow-[0_4px_16px_rgba(25,31,40,0.08)]"
            >
              <input
                type="text"
                value={quickPrompt}
                onChange={(e) => setQuickPrompt(e.target.value)}
                placeholder="점심 못 먹었어, 운동 바꿔줘..."
                aria-label="빠른 AI 코치 입력"
                className="min-w-0 flex-1 bg-transparent text-[14px] text-[#191F28] placeholder:text-[#8B95A1] focus:outline-none"
              />
              <button
                type="submit"
                disabled={!quickPrompt.trim() || isSendingQuickPrompt}
                aria-label="AI에게 보내기"
                className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#0064FF] text-white transition-colors hover:bg-[#1B64DA] disabled:opacity-40"
              >
                {isSendingQuickPrompt ? (
                  <Loader2
                    className="h-4 w-4 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <ArrowUp className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </form>
          </div>
        </div>
      ) : null}

      <MealAdjustSheet
        open={mealAdjustState.open}
        onClose={() =>
          setMealAdjustState((prev) => ({ ...prev, open: false }))
        }
        dateISO={todayISO}
        timeline={todayMealTimeline ?? undefined}
        slot={mealAdjustState.slot}
        dietProfile={dietProfile}
        defaultTab={mealAdjustState.defaultTab}
        onAiRequestSent={() => {
          if (!isDesktop) onNavigateCoach?.();
        }}
      />

      <CycleConsultView
        open={isCycleConsultOpen}
        onClose={() => setIsCycleConsultOpen(false)}
        onNavigateCoach={onNavigateCoach}
      />

      <BottomSheet
        open={isAddWorkoutOpen}
        onClose={() => setIsAddWorkoutOpen(false)}
        title="직접 오늘 운동 추가"
        description="종목과 세트를 입력하면 바로 오늘 운동을 시작할 수 있어요"
      >
        <div className="space-y-3.5 pb-2">
          <label className="block space-y-1 text-[13px] font-semibold text-[#4E5968]">
            <span>운동 제목</span>
            <input
              type="text"
              value={manualTitle}
              onChange={(e) => setManualTitle(e.target.value)}
              className="min-h-11 w-full rounded-[12px] bg-[#F2F4F6] px-3.5 text-[14px] font-bold text-[#191F28]"
            />
          </label>
          <label className="block space-y-1 text-[13px] font-semibold text-[#4E5968]">
            <span>첫 번째 종목</span>
            <input
              type="text"
              value={manualExerciseName}
              onChange={(e) => setManualExerciseName(e.target.value)}
              className="min-h-11 w-full rounded-[12px] bg-[#F2F4F6] px-3.5 text-[14px] font-bold text-[#191F28]"
            />
          </label>
          <div className="grid grid-cols-3 gap-2 tabular-nums">
            <label className="space-y-1 text-[12px] font-semibold text-[#4E5968]">
              <span>세트 수</span>
              <input
                type="number"
                min={1}
                value={manualSets}
                onChange={(e) => setManualSets(e.target.value)}
                className="min-h-10 w-full rounded-[10px] bg-[#F2F4F6] px-2.5 text-center text-[14px] font-bold text-[#191F28]"
              />
            </label>
            <label className="space-y-1 text-[12px] font-semibold text-[#4E5968]">
              <span>목표 횟수</span>
              <input
                type="text"
                value={manualReps}
                onChange={(e) => setManualReps(e.target.value)}
                className="min-h-10 w-full rounded-[10px] bg-[#F2F4F6] px-2.5 text-center text-[14px] font-bold text-[#191F28]"
              />
            </label>
            <label className="space-y-1 text-[12px] font-semibold text-[#4E5968]">
              <span>무게 (kg)</span>
              <input
                type="number"
                min={0}
                value={manualWeight}
                onChange={(e) => setManualWeight(e.target.value)}
                className="min-h-10 w-full rounded-[10px] bg-[#F2F4F6] px-2.5 text-center text-[14px] font-bold text-[#191F28]"
              />
            </label>
          </div>
          <button
            type="button"
            onClick={handleCreateManualWorkout}
            className="min-h-12 w-full cursor-pointer rounded-[14px] bg-[#0064FF] text-[15px] font-bold text-white transition-colors hover:bg-[#1B64DA]"
          >
            오늘 운동 저장하기
          </button>
        </div>
      </BottomSheet>
    </>
  );
}
