import { ChevronDown, Scale, Settings, Target } from 'lucide-react';
import { useState } from 'react';
import { BottomSheet, showToast } from '../../components/ui';
import {
  applyAiSessionOverride,
  findMatchingAiSessionOverride,
  isSessionLockedForAiOverride,
  resolveAiSuggestedTemplateId,
} from '../../domain/ai-plan';
import { TRAINING_GOAL_META } from '../../domain/body-metrics';
import {
  addIsoDays,
  calculateCnsFatigue,
  getDayKeyFromIsoDate,
  getMondayIsoDate,
} from '../../domain/fatigue-engine';
import {
  PT_BODY_PART_LABELS,
  isClassicProgram,
  resolveDayPlan,
  resolveWeekLayout,
  type DayPlan,
} from '../../domain/day-plan';
import {
  findHiitProtections,
  findRecentHiitMoves,
  type HiitPlan,
} from '../../domain/hiit-builder';
import {
  applyMesocycleToSession,
  getMesocycleProgress,
} from '../../domain/mesocycle';
import { getProgram } from '../../domain/program';
import { applyHighCnsTrim, prescribeSession } from '../../domain/progression-engine';
import { DAY_ORDER, ROUTINE_DAYS } from '../../domain/routine-model-a';
import type {
  CnsStatus,
  PrescribedExercise,
  PrescribedSession,
  TrainingProgram,
} from '../../domain/types';
import { useIsDesktop } from '../../hooks/useIsDesktop';
import { useSoundHaptics } from '../../hooks/useSoundHaptics';
import { getLocalTodayIso, useWorkoutStore } from '../../store/workout-store';
import { BodyCheckInSheet, TrainingGoalSheet } from '../body-metrics';
import { CycleSwitchSheet } from '../mesocycle';
import { DayStrip } from './DayStrip';
import { F45CheckinSheet } from './F45CheckinSheet';
import { HiitBuilderSheet } from './HiitBuilderSheet';
import { HiitPlanView } from './HiitPlanView';
import { LiftTemplateSheet } from './LiftTemplateSheet';
import { PtLogSheet } from './PtLogSheet';
import { RecoveryCheckSheet } from './RecoveryCheckSheet';
import { WeekPlanSheet } from './WeekPlanSheet';

export interface TodayViewProps {
  onOpenSettings: () => void;
}

const CNS_BADGE_STYLE: Record<
  CnsStatus,
  { container: string; dot: string; label: string }
> = {
  optimal: {
    container: 'bg-[#E8FAF0] text-[#027A48]',
    dot: 'bg-[#03B26C]',
    label: '최적',
  },
  caution: {
    container: 'bg-[#FFF5E6] text-[#B45309]',
    dot: 'bg-[#FF9F0A]',
    label: '보통',
  },
  overload: {
    container: 'bg-[#FFEBEE] text-[#C92A2A]',
    dot: 'bg-[#F04452]',
    label: '주의',
  },
};

function formatWeightText(
  weightKg: number,
  unit: PrescribedExercise['activeUnit'],
): string {
  if (unit === 'kg_added') {
    return weightKg > 0 ? `+${weightKg}kg` : '맨몸';
  }
  if (unit === 'kg_per_hand') {
    return `${weightKg}kg (한 손)`;
  }
  return `${weightKg}kg`;
}

function buildWeightMissionLine(exercise: PrescribedExercise): string {
  const cleanName = exercise.activeName.replace(/\s*\(탑세트\)\s*$/, '');
  const weightText = formatWeightText(
    exercise.prescribedWeightKg,
    exercise.activeUnit,
  );
  if (exercise.activeUnit === 'kg_meters') {
    const meters = exercise.definition.distanceMeters ?? 25;
    return `${cleanName} ${weightText} ${meters}m를 완주해요`;
  }
  const repRange =
    exercise.repsMin === exercise.repsMax
      ? `${exercise.repsMin}회`
      : `${exercise.repsMin}~${exercise.repsMax}회`;
  return `${cleanName} ${weightText} ${repRange}에 도전해요`;
}

function formatRoutinePreviewRow(exercise: PrescribedExercise): {
  targetText: string;
  weightText: string;
} {
  const weightText = formatWeightText(
    exercise.prescribedWeightKg,
    exercise.activeUnit,
  );
  if (exercise.activeUnit === 'kg_meters') {
    const meters = exercise.definition.distanceMeters ?? 25;
    return {
      targetText: `${exercise.sets}세트 × ${meters}m`,
      weightText,
    };
  }
  const repText =
    exercise.repsMin === exercise.repsMax
      ? `${exercise.repsMin}회`
      : `${exercise.repsMin}~${exercise.repsMax}회`;
  return {
    targetText: `${exercise.sets}세트 × ${repText}`,
    weightText,
  };
}

type DayKind = 'weight' | 'f45' | 'pt' | 'rest';

interface DayInfo {
  kind: DayKind;
  title: string;
  subtitle: string;
  f45DefaultFocus?: string;
}

/** Heading text for a day. The classic routine keeps its original names. */
function describeDay(plan: DayPlan, program: TrainingProgram): DayInfo {
  const routineDay = ROUTINE_DAYS[plan.dayKey];
  const classic = isClassicProgram(program);
  switch (plan.slot) {
    case 'lift':
      return {
        kind: 'weight',
        title: plan.template?.title ?? '웨이트',
        subtitle: plan.template?.subtitle ?? '',
      };
    case 'hiit':
      if (classic) {
        return routineDay.type === 'f45'
          ? {
              kind: 'f45',
              title: routineDay.title,
              subtitle: routineDay.subtitle,
              ...(routineDay.f45DefaultFocus
                ? { f45DefaultFocus: routineDay.f45DefaultFocus }
                : {}),
            }
          : {
              kind: 'f45',
              title: 'F45 하이브리드',
              subtitle: ROUTINE_DAYS.mon.subtitle,
            };
      }
      return {
        kind: 'f45',
        title: 'HIIT',
        subtitle: '강도와 하체 부담을 기록하면 다음 웨이트 추천에 반영돼요',
      };
    case 'pt':
      return {
        kind: 'pt',
        title: 'PT',
        subtitle: '등, 어깨는 트레이너와 해요',
      };
    case 'rest':
    default:
      return {
        kind: 'rest',
        title: ROUTINE_DAYS.thu.title,
        subtitle: ROUTINE_DAYS.thu.subtitle,
      };
  }
}

export function TodayView({ onOpenSettings }: TodayViewProps) {
  const isDemoMode = useWorkoutStore((s) => s.isDemoMode);
  const currentCycleWeek = useWorkoutStore((s) => s.currentCycleWeek);
  const selectedDayOverride = useWorkoutStore((s) => s.selectedDayOverride);
  const pendingCnsTrimForDay = useWorkoutStore((s) => s.pendingCnsTrimForDay);
  const userProfile = useWorkoutStore((s) => s.userProfile);
  const weightLogs = useWorkoutStore((s) => s.weightLogs);
  const f45Logs = useWorkoutStore((s) => s.f45Logs);
  const recoveryLogs = useWorkoutStore((s) => s.recoveryLogs);
  const activeSession = useWorkoutStore((s) => s.activeSession);
  const settings = useWorkoutStore((s) => s.settings);
  const programId = useWorkoutStore((s) => s.programId);
  const customDefaultWeeks = useWorkoutStore((s) => s.customDefaultWeeks);
  const weekLayoutOverrides = useWorkoutStore((s) => s.weekLayoutOverrides);
  const liftChoices = useWorkoutStore((s) => s.liftChoices);
  const ptLogs = useWorkoutStore((s) => s.ptLogs);
  const hiitPlans = useWorkoutStore((s) => s.hiitPlans);
  const trainingGoal = useWorkoutStore((s) => s.trainingGoal);
  const bodyCheckInLogs = useWorkoutStore((s) => s.bodyCheckInLogs);
  const activeCycle = useWorkoutStore((s) => s.activeCycle);
  const aiPlan = useWorkoutStore((s) => s.aiPlan);
  const dismissedAiPlanRevisions = useWorkoutStore(
    (s) => s.dismissedAiPlanRevisions,
  );
  const setHiitPlan = useWorkoutStore((s) => s.setHiitPlan);
  const chooseLiftTemplate = useWorkoutStore((s) => s.chooseLiftTemplate);
  const dismissAiPlanRevision = useWorkoutStore(
    (s) => s.dismissAiPlanRevision,
  );
  const restoreAiPlanRevision = useWorkoutStore(
    (s) => s.restoreAiPlanRevision,
  );

  const selectDay = useWorkoutStore((s) => s.selectDay);
  const togglePendingCnsTrim = useWorkoutStore((s) => s.togglePendingCnsTrim);
  const startWorkout = useWorkoutStore((s) => s.startWorkout);
  const resumeWorkout = useWorkoutStore((s) => s.resumeWorkout);
  const discardActiveWorkout = useWorkoutStore((s) => s.discardActiveWorkout);
  const advanceToNextCycle = useWorkoutStore((s) => s.advanceToNextCycle);
  const toggleRecoveryCheckItem = useWorkoutStore(
    (s) => s.toggleRecoveryCheckItem,
  );
  const resetToLiveCleanState = useWorkoutStore(
    (s) => s.resetToLiveCleanState,
  );

  const isDesktop = useIsDesktop();
  const { unlockAudio, triggerTapHaptic } = useSoundHaptics();

  const [isRoutineOpen, setIsRoutineOpen] = useState(false);
  const [isF45SheetOpen, setIsF45SheetOpen] = useState(false);
  const [isHiitBuilderOpen, setIsHiitBuilderOpen] = useState(false);
  const [isRecoverySheetOpen, setIsRecoverySheetOpen] = useState(false);
  const [isDemoResetSheetOpen, setIsDemoResetSheetOpen] = useState(false);
  const [isPtSheetOpen, setIsPtSheetOpen] = useState(false);
  const [isTemplateSheetOpen, setIsTemplateSheetOpen] = useState(false);
  const [isWeekSheetOpen, setIsWeekSheetOpen] = useState(false);
  const [isBodyCheckInOpen, setIsBodyCheckInOpen] = useState(false);
  const [isGoalSheetOpen, setIsGoalSheetOpen] = useState(false);
  const [isCycleSheetOpen, setIsCycleSheetOpen] = useState(false);

  const todayISO = getLocalTodayIso();
  const actualTodayKey = getDayKeyFromIsoDate(todayISO);
  const selectedDayKey = selectedDayOverride ?? actualTodayKey;
  const mondayISO = getMondayIsoDate(todayISO);
  const selectedDayOffset = Math.max(0, DAY_ORDER.indexOf(selectedDayKey));
  const selectedDateISO = addIsoDays(mondayISO, selectedDayOffset);
  const isPreviewingOtherDay = selectedDayKey !== actualTodayKey;

  const program = getProgram(programId);
  const layoutState = { customDefaultWeeks, weekLayoutOverrides };
  const weekLayout = resolveWeekLayout(program, mondayISO, layoutState);
  const plan = resolveDayPlan({
    program,
    dateISO: selectedDateISO,
    ...layoutState,
    liftChoices,
    weightLogs,
    f45Logs,
    ptLogs,
    todayISO,
  });
  const dayLabel = ROUTINE_DAYS[selectedDayKey].fullLabel;
  const dayDef = describeDay(plan, program);
  // F45 on the classic routine is a class with its own program.
  const canBuildHiit = dayDef.kind === 'f45' && !isClassicProgram(program);
  const hiitProtections = canBuildHiit
    ? findHiitProtections({
        program,
        dateISO: selectedDateISO,
        ...layoutState,
        liftChoices,
        weightLogs,
        f45Logs,
        ptLogs,
      })
    : [];
  const recentHiitMoves = canBuildHiit
    ? findRecentHiitMoves(f45Logs, selectedDateISO)
    : [];
  const savedHiitPlan: HiitPlan | undefined = canBuildHiit
    ? hiitPlans[selectedDateISO]
    : undefined;

  const activeCycleProgress = activeCycle
    ? getMesocycleProgress(activeCycle, todayISO)
    : null;
  const effectiveCycleWeek =
    activeCycle && currentCycleWeek === 6 ? 1 : currentCycleWeek;
  const effectiveCycleWeekForCns = activeCycle
    ? activeCycleProgress?.isDeloadWeek
      ? 6
      : effectiveCycleWeek
    : currentCycleWeek;

  const cns = calculateCnsFatigue({
    referenceDateISO: todayISO,
    cycleWeek: effectiveCycleWeekForCns,
    weightLogs,
    f45Logs,
    recoveryLogs,
  });

  const baseTemplate = plan.template;
  const matchedAiOverride =
    dayDef.kind === 'weight' && aiPlan
      ? findMatchingAiSessionOverride(aiPlan, {
          dateISO: selectedDateISO,
          dayKey: selectedDayKey,
          ...(baseTemplate ? { templateId: baseTemplate.id } : {}),
        })
      : null;

  const isAiLocked = isSessionLockedForAiOverride({
    dateISO: selectedDateISO,
    dayKey: selectedDayKey,
    ...(baseTemplate ? { templateId: baseTemplate.id } : {}),
    weightLogs,
    activeSession,
  });
  const isAiDismissed = Boolean(
    aiPlan && dismissedAiPlanRevisions.includes(aiPlan.revision),
  );
  const canShowAiBanner = Boolean(
    dayDef.kind === 'weight' &&
      aiPlan &&
      matchedAiOverride &&
      !isAiLocked &&
      activeSession?.dateISO !== selectedDateISO,
  );
  const isAiApplied = canShowAiBanner && !isAiDismissed;

  const aiSuggestedTemplateId = isAiApplied
    ? resolveAiSuggestedTemplateId(
        matchedAiOverride,
        program,
        Boolean(liftChoices[selectedDateISO]),
      )
    : undefined;
  const effectiveTemplate = aiSuggestedTemplateId
    ? (program.templates.find((t) => t.id === aiSuggestedTemplateId) ??
      baseTemplate)
    : baseTemplate;
  const effectiveDayTitle =
    dayDef.kind === 'weight' && effectiveTemplate
      ? effectiveTemplate.title
      : dayDef.title;

  const basePrescribed: PrescribedSession = effectiveTemplate
    ? prescribeSession({
        dayKey: selectedDayKey,
        template: effectiveTemplate,
        cycleWeek: effectiveCycleWeek,
        weightLogs,
        baseOneRm: userProfile.baseOneRm,
        preferAlternatives: settings.preferAlternatives,
      })
    : {
        dayKey: selectedDayKey,
        title: dayDef.title,
        subtitle: dayDef.subtitle,
        cycleWeek: effectiveCycleWeek,
        isDeloadWeek: effectiveCycleWeek === 6,
        cnsTrimApplied: false,
        exercises: [],
      };

  const mesocycleAppliedResult =
    dayDef.kind === 'weight' && activeCycle
      ? applyMesocycleToSession(basePrescribed, activeCycle, todayISO)
      : null;
  const mesocycleAdjustedPrescribed =
    mesocycleAppliedResult?.session ?? basePrescribed;

  const isCnsTrimApplied =
    dayDef.kind === 'weight' &&
    cns.shouldSuggestBackoffTrim &&
    !mesocycleAdjustedPrescribed.isDeloadWeek &&
    pendingCnsTrimForDay === selectedDayKey;

  const cnsAdjustedPrescribed = isCnsTrimApplied
    ? applyHighCnsTrim(mesocycleAdjustedPrescribed)
    : mesocycleAdjustedPrescribed;

  const aiAppliedResult =
    isAiApplied && matchedAiOverride
      ? applyAiSessionOverride(cnsAdjustedPrescribed, matchedAiOverride)
      : null;
  const prescribed = aiAppliedResult?.session ?? cnsAdjustedPrescribed;
  const aiChangeHighlights = aiAppliedResult?.changeHighlights ?? [];

  const existingWeightLog = weightLogs.find(
    (log) => log.dateISO === selectedDateISO && log.dayKey === selectedDayKey,
  );
  const existingF45Log = f45Logs.find(
    (log) => log.dateISO === selectedDateISO,
  );
  const existingRecoveryLog = recoveryLogs.find(
    (log) => log.dateISO === selectedDateISO,
  );
  const existingPtLog = ptLogs.find((log) => log.dateISO === selectedDateISO);
  const recommendation = plan.recommendation;
  const recommendedTemplate = recommendation
    ? program.templates.find((t) => t.id === recommendation.templateId)
    : undefined;

  const primaryExercise =
    prescribed.exercises.find((ex) => ex.definition.role === 'top') ??
    prescribed.exercises[0];

  const totalPlannedSets = prescribed.exercises.reduce(
    (sum, ex) => sum + ex.sets,
    0,
  );
  const estimatedMinutes =
    dayDef.kind === 'weight'
      ? Math.max(30, Math.round((totalPlannedSets * 4) / 5) * 5)
      : dayDef.kind === 'f45'
        ? 45
        : dayDef.kind === 'pt'
          ? 60
          : 0;

  let missionText = `${dayDef.title} 루틴을 진행해요`;
  let statusPillLabel = '준비 완료';
  let statusPillClass = 'bg-[#E8F3FF] text-[#1B64DA]';

  if (dayDef.kind === 'weight' && primaryExercise) {
    missionText = buildWeightMissionLine(primaryExercise);
    if (existingWeightLog) {
      statusPillLabel = '오늘 기록 완료';
      statusPillClass = 'bg-[#E8FAF0] text-[#027A48]';
    } else {
      statusPillLabel = primaryExercise.progressionBadge;
      if (primaryExercise.progressionTone === 'increase') {
        statusPillClass = 'bg-[#E8FAF0] text-[#027A48]';
      } else if (primaryExercise.progressionTone === 'decrease') {
        statusPillClass = 'bg-[#FFF5E6] text-[#B45309]';
      } else {
        statusPillClass = 'bg-[#E8F3FF] text-[#1B64DA]';
      }
    }
  } else if (dayDef.kind === 'f45') {
    missionText = isClassicProgram(program)
      ? `${dayDef.title} 출석과 강도를 기록해요`
      : existingF45Log?.moves?.length
        ? existingF45Log.moves.join(', ')
        : savedHiitPlan
          ? '구성대로 하고 끝나면 강도를 기록해요'
          : '구성을 추천받고 강도와 하체 부담을 기록해요';
    if (existingF45Log) {
      statusPillLabel = `출석 완료 (RPE ${existingF45Log.rpe})`;
      statusPillClass = 'bg-[#E8FAF0] text-[#027A48]';
    } else {
      statusPillLabel = '컨디셔닝';
      statusPillClass = 'bg-[#E8F3FF] text-[#1B64DA]';
    }
  } else if (dayDef.kind === 'pt') {
    missionText = existingPtLog
      ? `${existingPtLog.parts.map((p) => PT_BODY_PART_LABELS[p]).join(', ')} PT를 받았어요`
      : 'PT를 받고 한 부위를 기록해요';
    statusPillLabel = existingPtLog ? 'PT 완료' : 'PT';
    statusPillClass = existingPtLog
      ? 'bg-[#E8FAF0] text-[#027A48]'
      : 'bg-[#E8F3FF] text-[#1B64DA]';
  } else if (dayDef.kind === 'rest') {
    const checkedCount = existingRecoveryLog?.checkedItemIds.length ?? 0;
    missionText = '4가지 회복 루틴을 체크해요';
    statusPillLabel =
      checkedCount > 0 ? `회복 ${checkedCount}/4 완료` : '휴식 및 영양';
    statusPillClass =
      checkedCount === 4
        ? 'bg-[#E8FAF0] text-[#027A48]'
        : 'bg-[#E8F3FF] text-[#1B64DA]';
  }

  const cnsStyle = CNS_BADGE_STYLE[cns.status];

  let activeCompletedCount = 0;
  let activeTotalCount = 0;
  if (activeSession) {
    for (const ex of activeSession.exercises) {
      for (const s of ex.sets) {
        activeTotalCount += 1;
        if (s.completed || s.skipped) {
          activeCompletedCount += 1;
        }
      }
    }
  }

  const handleStartWeight = () => {
    unlockAudio();
    triggerTapHaptic();
    startWorkout(selectedDayKey, {
      applyCnsTrim: isCnsTrimApplied,
      dateISO: todayISO,
      ...(effectiveTemplate ? { templateId: effectiveTemplate.id } : {}),
      ...(baseTemplate ? { baseTemplateId: baseTemplate.id } : {}),
    });
  };

  const handleResumeWeight = () => {
    unlockAudio();
    triggerTapHaptic();
    resumeWorkout();
  };

  return (
    <main className="mx-auto w-full max-w-md space-y-4 px-4 pt-[calc(0.75rem+env(safe-area-inset-top,0px))] pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))] lg:max-w-5xl lg:space-y-6 lg:px-8 lg:py-8">
      <header className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {activeCycle && activeCycleProgress ? (
            <button
              type="button"
              onClick={() => {
                triggerTapHaptic();
                setIsCycleSheetOpen(true);
              }}
              className="inline-flex min-h-11 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-full bg-white px-3 py-1 text-[13px] font-bold text-[#191F28] shadow-[0_1px_2px_rgba(15,23,42,0.04)] tabular-nums hover:bg-[#F8FAFC] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              {activeCycleProgress.shortLabel} {activeCycleProgress.currentWeek}
              주차 / {activeCycleProgress.plannedWeeks}주
            </button>
          ) : (
            <span className="inline-flex min-h-8 shrink-0 items-center whitespace-nowrap rounded-full bg-white px-3 py-1 text-[13px] font-bold text-[#191F28] shadow-[0_1px_2px_rgba(15,23,42,0.04)] tabular-nums">
              {currentCycleWeek === 6
                ? '6주차 디로딩 주간'
                : `${currentCycleWeek}주차 (6주 주기)`}
            </span>
          )}

          {isDemoMode ? (
            <button
              type="button"
              onClick={() => setIsDemoResetSheetOpen(true)}
              className="inline-flex min-h-12 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-full bg-[#E8F3FF] px-3 text-[13px] font-semibold text-[#1B64DA] hover:bg-[#D5E8FF] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              체험 데이터
            </button>
          ) : null}
        </div>

        {!isDesktop ? (
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="설정 열기"
            className="inline-flex min-h-12 min-w-12 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-[#4E5968] shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:bg-[#E5E8EB]/60 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            <Settings className="h-5 w-5" aria-hidden="true" />
          </button>
        ) : null}
      </header>

      <div className="space-y-4 lg:grid lg:grid-cols-12 lg:items-start lg:gap-6 lg:space-y-0">
        <div className="space-y-4 lg:col-span-7">

      <DayStrip
        todayISO={todayISO}
        actualTodayKey={actualTodayKey}
        selectedDayKey={selectedDayKey}
        weekLayout={weekLayout}
        weightLogs={weightLogs}
        f45Logs={f45Logs}
        recoveryLogs={recoveryLogs}
        ptLogs={ptLogs}
        onSelectDay={selectDay}
        onOpenWeekPlan={() => {
          triggerTapHaptic();
          setIsWeekSheetOpen(true);
        }}
      />

      <section
        aria-label="신체 체크인 및 목적 빠른 실행"
        className="flex flex-wrap items-center gap-2"
      >
        <button
          type="button"
          onClick={() => {
            triggerTapHaptic();
            setIsBodyCheckInOpen(true);
          }}
          className="inline-flex min-h-12 min-w-[168px] flex-1 cursor-pointer items-center justify-between gap-2 rounded-[16px] bg-white px-3.5 text-[13px] font-bold text-[#191F28] shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:bg-[#F8FAFC] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <Scale
              className="h-4 w-4 shrink-0 text-[#1B64DA]"
              aria-hidden="true"
            />
            <span className="truncate">신체 체크인</span>
          </span>
          <span
            className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-bold ${
              bodyCheckInLogs[todayISO]
                ? 'bg-[#E8FAF0] text-[#027A48]'
                : 'bg-[#E8F3FF] text-[#1B64DA]'
            }`}
          >
            {bodyCheckInLogs[todayISO] ? '오늘 완료' : '기록하기'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            triggerTapHaptic();
            setIsGoalSheetOpen(true);
          }}
          className="inline-flex min-h-12 max-w-full min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-[16px] bg-white px-3 text-[13px] font-bold text-[#4E5968] shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:bg-[#F8FAFC] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
        >
          <Target
            className="h-4 w-4 shrink-0 text-[#1B64DA]"
            aria-hidden="true"
          />
          <span className="truncate">
            {TRAINING_GOAL_META[trainingGoal.primary].label}
          </span>
        </button>
      </section>

      {!activeCycle && currentCycleWeek === 6 ? (
        <section className="rounded-[20px] bg-[#E8F3FF] p-5 space-y-3">
          <p className="text-[14px] font-semibold leading-relaxed text-[#191F28]">
            6주차 디로딩 주간이에요. 중량은 유지하고 세트 수만 절반으로 줄여요.
          </p>
          <button
            type="button"
            onClick={() => {
              triggerTapHaptic();
              advanceToNextCycle();
              showToast('새 사이클 1주차를 시작해요');
            }}
            className="min-h-12 w-full cursor-pointer rounded-[14px] bg-white px-4 text-[15px] font-bold text-[#1B64DA] hover:bg-[#F8FBFF] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            새 사이클 1주차 시작하기
          </button>
        </section>
      ) : null}

      <section
        aria-label="오늘의 훈련 요약"
        className="rounded-[24px] bg-white p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-5"
      >
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-[22px] font-bold tracking-tight text-[#191F28]">
              {dayLabel} {effectiveDayTitle}
            </h1>
            {isPreviewingOtherDay ? (
              <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-[#F2F4F6] px-2.5 py-1 text-[12px] font-semibold text-[#4E5968]">
                미리보기 날짜
              </span>
            ) : null}
          </div>
          <p className="text-[14px] leading-relaxed text-[#4E5968]">
            {dayDef.kind === 'weight' ? prescribed.subtitle : dayDef.subtitle}
          </p>
        </div>

        {dayDef.kind === 'weight' &&
        recommendation &&
        plan.templateSource !== 'fixed' ? (
          <div className="space-y-2">
            {plan.templateSource === 'recommended' ? (
              <ul aria-label="추천 이유" className="flex flex-wrap gap-1.5">
                {recommendation.reasons.map((reason) => (
                  <li
                    key={reason}
                    className="rounded-full bg-[#F2F4F6] px-2.5 py-1 text-[12px] font-semibold text-[#4E5968]"
                  >
                    {reason}
                  </li>
                ))}
              </ul>
            ) : recommendedTemplate &&
              recommendedTemplate.id !== plan.template?.id ? (
              <p className="text-[13px] font-medium text-[#4E5968]">
                직접 골랐어요. 추천은 {recommendedTemplate.title}예요
              </p>
            ) : null}
            {plan.templateSource === 'recommended' && recommendation.warning ? (
              <p className="rounded-[14px] bg-[#FFF5E6] px-3 py-2 text-[13px] font-semibold leading-relaxed text-[#B45309]">
                {recommendation.warning}
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="space-y-2.5 border-t border-[#F2F4F6] pt-4">
          <p className="text-[17px] font-bold leading-snug text-[#191F28] tabular-nums">
            {missionText}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`inline-flex items-center whitespace-nowrap rounded-full px-3 py-1 text-[12px] font-bold tabular-nums ${statusPillClass}`}
            >
              {statusPillLabel}
            </span>
            {dayDef.kind === 'weight' &&
            prescribed.appliedMesocycle &&
            !existingWeightLog ? (
              <span className="inline-flex items-center whitespace-nowrap rounded-full bg-[#F2F4F6] px-3 py-1 text-[12px] font-bold text-[#4E5968] tabular-nums">
                {prescribed.appliedMesocycle.label}{' '}
                {prescribed.appliedMesocycle.currentWeek}주차
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#F2F4F6] pt-4">
          <span className="whitespace-nowrap text-[13px] font-semibold text-[#6B7684] tabular-nums">
            {dayDef.kind === 'rest'
              ? '수면 및 영양 관리'
              : `예상 시간 약 ${estimatedMinutes}분`}
          </span>

          <span
            className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1 text-[12px] font-bold tabular-nums ${cnsStyle.container}`}
          >
            <span
              aria-hidden="true"
              className={`h-2 w-2 rounded-full ${cnsStyle.dot}`}
            />
            <span>
              신경계 피로도 {cns.score} {cnsStyle.label}
            </span>
          </span>
        </div>
      </section>

      {isAiApplied && aiPlan && matchedAiOverride ? (
        <section
          aria-label="AI 루틴 조정"
          className="rounded-[20px] bg-[#E8F3FF] p-5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center whitespace-nowrap rounded-full bg-white px-2.5 py-1 text-[12px] font-bold text-[#1B64DA]">
                AI 루틴 조정
              </span>
              {matchedAiOverride.deload ? (
                <span className="inline-flex items-center whitespace-nowrap rounded-full bg-[#FFF5E6] px-2.5 py-1 text-[12px] font-bold text-[#B45309]">
                  디로드 제안
                </span>
              ) : null}
            </div>
            {aiPlan.basedOnLogDate ? (
              <span className="text-[12px] font-medium text-[#4E5968] tabular-nums">
                {aiPlan.basedOnLogDate} 기록 반영
              </span>
            ) : null}
          </div>

          <div className="space-y-1">
            <p className="text-[15px] font-bold leading-snug text-[#191F28]">
              {aiPlan.summary}
            </p>
            <p className="text-[13px] leading-relaxed text-[#4E5968]">
              {matchedAiOverride.reason}
            </p>
            {matchedAiOverride.intensityNote ? (
              <p className="text-[12px] font-semibold text-[#1B64DA]">
                {matchedAiOverride.intensityNote}
              </p>
            ) : null}
            {aiPlan.coachingNote ? (
              <p className="text-[12px] leading-relaxed text-[#4E5968]">
                {aiPlan.coachingNote}
              </p>
            ) : null}
          </div>

          {aiChangeHighlights.length > 0 ? (
            <ul className="space-y-1 rounded-[14px] bg-white/80 px-3.5 py-2.5 text-[12px] font-medium text-[#191F28] tabular-nums">
              {aiChangeHighlights.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}

          <button
            type="button"
            onClick={() => {
              triggerTapHaptic();
              dismissAiPlanRevision(aiPlan.revision);
              showToast('원래 루틴으로 되돌렸어요');
            }}
            className="min-h-12 w-full cursor-pointer rounded-[14px] bg-white px-4 text-[14px] font-bold text-[#191F28] hover:bg-[#F8FBFF] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            원래 루틴 유지
          </button>
        </section>
      ) : canShowAiBanner && isAiDismissed && aiPlan && matchedAiOverride ? (
        <section
          aria-label="AI 루틴 조정 해제됨"
          className="rounded-[20px] bg-white p-4 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-2.5"
        >
          <div className="space-y-1">
            <p className="text-[13px] font-bold text-[#191F28]">
              원래 루틴을 유지하고 있어요
            </p>
            <p className="text-[12px] leading-relaxed text-[#4E5968]">
              {aiPlan.summary}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              triggerTapHaptic();
              restoreAiPlanRevision(aiPlan.revision);
              showToast('AI 루틴 조정을 다시 적용했어요');
            }}
            className="min-h-12 w-full cursor-pointer rounded-[14px] bg-[#E8F3FF] px-4 text-[14px] font-bold text-[#1B64DA] hover:bg-[#D5E8FF] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            AI 조정 다시 적용
          </button>
        </section>
      ) : null}

        </div>

        <div className="space-y-4 lg:col-span-5">
      {dayDef.kind === 'weight' &&
      cns.shouldSuggestBackoffTrim &&
      !mesocycleAdjustedPrescribed.isDeloadWeek ? (
        <section className="rounded-[20px] bg-[#FFF5E6] p-5 space-y-3">
          <p className="text-[14px] font-semibold leading-relaxed text-[#191F28]">
            피로도가 높아요. 백오프 1세트를 줄일까요?
          </p>
          <button
            type="button"
            aria-pressed={isCnsTrimApplied}
            onClick={() => {
              triggerTapHaptic();
              togglePendingCnsTrim(selectedDayKey);
            }}
            className={`min-h-12 w-full cursor-pointer rounded-[14px] px-4 text-[14px] font-bold active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6] ${
              isCnsTrimApplied
                ? 'bg-[#B45309] text-white'
                : 'bg-white text-[#B45309]'
            }`}
          >
            {isCnsTrimApplied
              ? '감량 적용됨 (누르면 해제)'
              : '백오프 1세트 줄이기 적용'}
          </button>
        </section>
      ) : null}

      {dayDef.kind === 'weight' && prescribed.exercises.length > 0 ? (
        <section className="rounded-[20px] bg-white px-5 py-1 shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
          <button
            type="button"
            aria-expanded={isRoutineOpen}
            onClick={() => setIsRoutineOpen((prev) => !prev)}
            className="flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            <span className="text-[15px] font-semibold text-[#191F28] tabular-nums">
              오늘 루틴 {prescribed.exercises.length}종목 살펴보기
            </span>
            <ChevronDown
              aria-hidden="true"
              className={`h-5 w-5 shrink-0 text-[#6B7684] transition-transform duration-150 ${
                isRoutineOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {isRoutineOpen ? (
            <div className="divide-y divide-[#F2F4F6] pb-2">
              {prescribed.exercises.map((exercise) => {
                const row = formatRoutinePreviewRow(exercise);
                return (
                  <div
                    key={exercise.definition.id}
                    className="flex items-start justify-between gap-3 py-3"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="text-[14px] font-semibold leading-snug text-[#191F28]">
                          {exercise.activeName}
                        </p>
                        {exercise.aiAdjustmentReason ? (
                          <span className="inline-flex items-center whitespace-nowrap rounded-full bg-[#E8F3FF] px-2 py-0.5 text-[11px] font-bold text-[#1B64DA]">
                            {exercise.progressionBadge}
                          </span>
                        ) : exercise.mesocycleBadge ? (
                          <span className="inline-flex items-center whitespace-nowrap rounded-full bg-[#F2F4F6] px-2 py-0.5 text-[11px] font-bold text-[#4E5968]">
                            {exercise.mesocycleBadge}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-0.5 text-[12px] font-medium text-[#6B7684] tabular-nums">
                        {row.targetText}
                      </p>
                      {exercise.aiAdjustmentReason ? (
                        <p className="mt-0.5 text-[12px] leading-snug text-[#1B64DA]">
                          {exercise.aiAdjustmentReason}
                        </p>
                      ) : exercise.mesocycleReason ? (
                        <p className="mt-0.5 text-[12px] leading-snug text-[#4E5968]">
                          {exercise.mesocycleReason}
                        </p>
                      ) : null}
                    </div>
                    <span className="shrink-0 text-[14px] font-bold text-[#1B64DA] tabular-nums">
                      {row.weightText}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : null}
        </section>
      ) : null}

      {savedHiitPlan ? (
        <HiitPlanView plan={savedHiitPlan} showReasons={false} />
      ) : null}

      {dayDef.kind === 'weight' && !activeSession && !existingWeightLog ? (
        <div className="flex flex-wrap justify-end gap-2">
          {plan.templateSource === 'chosen' ? (
            <button
              type="button"
              onClick={() => {
                triggerTapHaptic();
                chooseLiftTemplate(selectedDateISO, null);
              }}
              className="inline-flex min-h-12 cursor-pointer items-center whitespace-nowrap rounded-[12px] px-3 text-[14px] font-semibold text-[#4E5968] hover:bg-white/70 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              {plan.recommendation ? '추천대로 하기' : '원래 루틴으로'}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => {
              triggerTapHaptic();
              setIsTemplateSheetOpen(true);
            }}
            className="inline-flex min-h-12 cursor-pointer items-center whitespace-nowrap rounded-[12px] px-3 text-[14px] font-semibold text-[#1B64DA] hover:bg-white/70 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            다른 루틴 고르기
          </button>
        </div>
      ) : null}

      <div className="space-y-2 pt-1">
        {activeSession ? (
          <>
            <button
              type="button"
              onClick={handleResumeWeight}
              className="min-h-[56px] w-full cursor-pointer rounded-[18px] bg-[#1B64DA] px-5 text-[17px] font-bold text-white tabular-nums hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              이어서 운동하기 ({activeCompletedCount}/{activeTotalCount} 세트)
            </button>
            <button
              type="button"
              onClick={() => {
                triggerTapHaptic();
                discardActiveWorkout();
                showToast('진행 중인 운동 기록을 비웠어요');
              }}
              className="min-h-12 w-full cursor-pointer rounded-[16px] px-4 text-[14px] font-semibold text-[#4E5968] hover:bg-white/70 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              진행 중인 기록 비우기
            </button>
          </>
        ) : dayDef.kind === 'weight' ? (
          <button
            type="button"
            onClick={handleStartWeight}
            className="min-h-[56px] w-full cursor-pointer rounded-[18px] bg-[#1B64DA] px-5 text-[17px] font-bold text-white hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            {isPreviewingOtherDay
              ? `${dayLabel} ${dayDef.title} 당겨서 시작하기`
              : '오늘 운동 시작하기'}
          </button>
        ) : canBuildHiit ? (
          <>
            <button
              type="button"
              onClick={() => {
                triggerTapHaptic();
                if (savedHiitPlan || existingF45Log) {
                  setIsF45SheetOpen(true);
                } else {
                  setIsHiitBuilderOpen(true);
                }
              }}
              className="min-h-[56px] w-full cursor-pointer rounded-[18px] bg-[#1B64DA] px-5 text-[17px] font-bold text-white hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              {existingF45Log
                ? 'HIIT 기록 수정하기'
                : savedHiitPlan
                  ? 'HIIT 끝내고 기록하기'
                  : 'HIIT 구성 추천받기'}
            </button>
            <button
              type="button"
              onClick={() => {
                triggerTapHaptic();
                if (savedHiitPlan || existingF45Log) {
                  setIsHiitBuilderOpen(true);
                } else {
                  setIsF45SheetOpen(true);
                }
              }}
              className="min-h-12 w-full cursor-pointer rounded-[16px] px-4 text-[14px] font-semibold text-[#4E5968] hover:bg-white/70 active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
            >
              {savedHiitPlan
                ? '구성 다시 짜기'
                : existingF45Log
                  ? 'HIIT 구성 추천받기'
                  : '추천 없이 바로 기록하기'}
            </button>
          </>
        ) : dayDef.kind === 'f45' ? (
          <button
            type="button"
            onClick={() => {
              triggerTapHaptic();
              setIsF45SheetOpen(true);
            }}
            className="min-h-[56px] w-full cursor-pointer rounded-[18px] bg-[#1B64DA] px-5 text-[17px] font-bold text-white hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            {isClassicProgram(program)
              ? existingF45Log
                ? 'F45 기록 수정하기'
                : '오늘 F45 출석 기록하기'
              : existingF45Log
                ? 'HIIT 기록 수정하기'
                : 'HIIT 기록하기'}
          </button>
        ) : dayDef.kind === 'pt' ? (
          <button
            type="button"
            onClick={() => {
              triggerTapHaptic();
              setIsPtSheetOpen(true);
            }}
            className="min-h-[56px] w-full cursor-pointer rounded-[18px] bg-[#1B64DA] px-5 text-[17px] font-bold text-white hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            {existingPtLog ? 'PT 기록 수정하기' : 'PT 기록하기'}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              triggerTapHaptic();
              setIsRecoverySheetOpen(true);
            }}
            className="min-h-[56px] w-full cursor-pointer rounded-[18px] bg-[#1B64DA] px-5 text-[17px] font-bold text-white hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            오늘 회복 체크하기
          </button>
        )}
      </div>
        </div>
      </div>

      <F45CheckinSheet
        open={isF45SheetOpen}
        onClose={() => setIsF45SheetOpen(false)}
        dateISO={selectedDateISO}
        dayKey={selectedDayKey}
        defaultFocus={dayDef.f45DefaultFocus}
        existingLog={existingF45Log}
        label={isClassicProgram(program) ? 'F45' : 'HIIT'}
        {...(savedHiitPlan ? { plan: savedHiitPlan } : {})}
      />

      {canBuildHiit ? (
        <HiitBuilderSheet
          key={`${selectedDateISO}:${savedHiitPlan?.moveNames.join() ?? ''}`}
          open={isHiitBuilderOpen}
          onClose={() => setIsHiitBuilderOpen(false)}
          dateISO={selectedDateISO}
          protections={hiitProtections}
          recentMoveNames={recentHiitMoves}
          {...(savedHiitPlan ? { initialPlan: savedHiitPlan } : {})}
          onUsePlan={(picked) => {
            setHiitPlan(selectedDateISO, picked);
            setIsHiitBuilderOpen(false);
            showToast('오늘 HIIT 구성을 정했어요');
          }}
        />
      ) : null}

      <PtLogSheet
        open={isPtSheetOpen}
        onClose={() => setIsPtSheetOpen(false)}
        dateISO={selectedDateISO}
        existingLog={existingPtLog}
      />

      <LiftTemplateSheet
        open={isTemplateSheetOpen}
        onClose={() => setIsTemplateSheetOpen(false)}
        templates={program.templates}
        currentTemplateId={plan.template?.id}
        recommendedTemplateId={recommendation?.templateId}
        doneTemplateIds={recommendation?.doneTemplateIds ?? []}
        onPick={(templateId) => {
          const backToDefault =
            plan.templateSource === 'fixed'
              ? templateId === plan.template?.id
              : templateId === recommendation?.templateId;
          chooseLiftTemplate(selectedDateISO, backToDefault ? null : templateId);
          setIsTemplateSheetOpen(false);
        }}
      />

      <WeekPlanSheet
        open={isWeekSheetOpen}
        onClose={() => setIsWeekSheetOpen(false)}
        mondayISO={mondayISO}
        weekLayout={weekLayout}
        hasWeekChanges={Boolean(weekLayoutOverrides[mondayISO])}
      />

      <RecoveryCheckSheet
        open={isRecoverySheetOpen}
        onClose={() => setIsRecoverySheetOpen(false)}
        dateISO={selectedDateISO}
        checkedItemIds={existingRecoveryLog?.checkedItemIds ?? []}
        onToggleItem={toggleRecoveryCheckItem}
      />

      <BodyCheckInSheet
        open={isBodyCheckInOpen}
        onClose={() => setIsBodyCheckInOpen(false)}
        dateISO={todayISO}
      />

      <TrainingGoalSheet
        open={isGoalSheetOpen}
        onClose={() => setIsGoalSheetOpen(false)}
      />

      <CycleSwitchSheet
        open={isCycleSheetOpen}
        onClose={() => setIsCycleSheetOpen(false)}
      />

      <BottomSheet
        open={isDemoResetSheetOpen}
        onClose={() => setIsDemoResetSheetOpen(false)}
        title="체험 데이터를 초기화할까요?"
        description="샘플로 채워진 4주 기록을 지우고 내 실제 기록으로 1주차부터 시작할 수 있어요"
      >
        <div className="space-y-2.5">
          <button
            type="button"
            onClick={() => {
              triggerTapHaptic();
              resetToLiveCleanState();
              setIsDemoResetSheetOpen(false);
              showToast('내 기록 모드로 1주차부터 시작해요');
            }}
            className="min-h-[56px] w-full cursor-pointer rounded-[18px] bg-[#1B64DA] px-5 text-[17px] font-bold text-white hover:bg-[#1552B8] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            내 기록으로 새로 시작하기
          </button>
          <button
            type="button"
            onClick={() => setIsDemoResetSheetOpen(false)}
            className="min-h-[52px] w-full cursor-pointer rounded-[18px] bg-[#F2F4F6] px-5 text-[16px] font-semibold text-[#4E5968] hover:bg-[#E5E8EB] active:scale-[0.97] transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3182F6]"
          >
            계속 체험하기
          </button>
        </div>
      </BottomSheet>
    </main>
  );
}
