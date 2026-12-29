import { addIsoDays, parseIsoDateToUtcDays } from './fatigue-engine';
import { clamp } from './math';
import { getMesocycleVolumeBand, type CyclePhaseId } from './mesocycle';
import {
  DAY_ORDER,
  MUSCLE_GROUP_LABELS,
  ROUTINE_DAYS,
  findExerciseById,
} from './routine-model-a';
import type {
  CycleWeek,
  MuscleGroupId,
  MuscleVolumeSummary,
  WeightSessionLog,
} from './types';

export const MUSCLE_GROUP_ORDER: readonly MuscleGroupId[] = [
  'chest',
  'back',
  'quads',
  'posterior_chain',
  'shoulders_arms',
  'functional_core',
];

export const WEEKLY_VOLUME_TARGETS: Record<
  MuscleGroupId,
  { min: number; max: number }
> = {
  chest: { min: 10, max: 14 },
  back: { min: 10, max: 14 },
  quads: { min: 10, max: 14 },
  posterior_chain: { min: 10, max: 14 },
  shoulders_arms: { min: 10, max: 14 },
  functional_core: { min: 10, max: 14 },
};

const MUSCLE_GROUP_SET = new Set<string>(MUSCLE_GROUP_ORDER);

function classifyMuscleGroupLabel(raw: string): MuscleGroupId | null {
  if (!raw || raw === 'custom' || raw === 'other' || raw === 'full_body') {
    return null;
  }
  if (MUSCLE_GROUP_SET.has(raw)) {
    return raw as MuscleGroupId;
  }
  if (
    /\b(posterior[_ -]?chain|hamstrings?|glutes?|hinge)\b/.test(raw) ||
    /후면|햄스트링|둔근|엉덩이/.test(raw)
  ) {
    return 'posterior_chain';
  }
  if (
    /\b(quads?|quadriceps?|legs?|lower[_ -]?body)\b/.test(raw) ||
    /하체|대퇴|허벅지/.test(raw)
  ) {
    return 'quads';
  }
  if (
    /\b(shoulders?|delts?|arms?|biceps?|triceps?|upper[_ -]?arms?)\b/.test(raw) ||
    /어깨|삼각근|팔|이두|삼두|숄더/.test(raw)
  ) {
    return 'shoulders_arms';
  }
  if (/\b(chest|pecs?|pectorals?)\b/.test(raw) || /가슴|흉근|체스트/.test(raw)) {
    return 'chest';
  }
  if (
    /\b(back|lats?|rhomboids?|traps?|upper[_ -]?back|mid[_ -]?back)\b/.test(raw) ||
    /등|광배|승모/.test(raw)
  ) {
    return 'back';
  }
  if (
    /\b(core|abs?|functional|carry|conditioning)\b/.test(raw) ||
    /코어|복근|기능성/.test(raw)
  ) {
    return 'functional_core';
  }
  return null;
}

function classifyExerciseNameToMuscleGroup(name: string): MuscleGroupId | null {
  if (!name) return null;

  // 1. Compound & disambiguated patterns first so e.g. "back squat" / "로우 바 스쿼트"
  //    never fall into "back", and "rear delt fly" / "upright row" never fall into "chest" or "back".
  if (
    /레그\s*컬|leg\s*curl|햄스트링|hamstrings?|둔근|엉덩이|glutes?|힙\s*쓰러스트|hip\s*thrust|데드리프트|deadlift|\brdl\b|굿\s*모닝|good\s*morning|백\s*익스텐션|back\s*extension/.test(
      name,
    )
  ) {
    return 'posterior_chain';
  }

  if (
    /스쿼트|squat|레그\s*프레스|leg\s*press|레그\s*익스텐션|leg\s*extension|런지|lunge|하체|대퇴|허벅지|\bquads?\b/.test(
      name,
    )
  ) {
    return 'quads';
  }

  if (
    /리어\s*델트|rear\s*delt|후면\s*삼각근|업라이트\s*로우|upright\s*row|페이스\s*풀|face\s*pull|레터럴\s*레이즈|사이드\s*레터럴|lateral\s*raise|숄더|어깨|삼각근|\bshoulders?\b|\bdelts?\b|오버헤드|overhead|밀리터리|military|\bohp\b|이두|삼두|\bbiceps?\b|\btriceps?\b|푸쉬다운|pushdown|해머\s*컬|바벨\s*컬|덤벨\s*컬|프리처\s*컬|인클라인\s*컬|\bcurls?\b|컬\b|\barms?\b/.test(
      name,
    )
  ) {
    return 'shoulders_arms';
  }

  if (
    /가슴|흉근|벤치|bench|체스트|chest|pecs?|딥스|\bdips?\b|플라이|\bfly\b|푸쉬업|push[\s_-]?up/.test(
      name,
    )
  ) {
    return 'chest';
  }

  if (
    /풀다운|pulldown|풀업|pull[\s_-]?up|친업|chin[\s_-]?up|로우|\brows?\b|등|광배|승모|\b(back|lats?|rhomboids?|traps?)\b/.test(
      name,
    )
  ) {
    return 'back';
  }

  if (
    /코어|복근|플랭크|plank|레그\s*레이즈|leg\s*raise|캐리|carry|파머스|farmers|\b(core|abs?|functional)\b/.test(
      name,
    )
  ) {
    return 'functional_core';
  }

  return null;
}

/**
 * Resolves a dynamic/PT exercise's muscle group label or exercise name into a
 * canonical `MuscleGroupId` so completed PT and custom workouts contribute to
 * weekly muscle volume summaries alongside static routine exercises.
 *
 * Classifies `muscleGroup` strictly first, falling back to `exerciseName` only
 * when `muscleGroup` is omitted or unrecognized (such as `'custom'`).
 */
export function resolveMuscleGroupId(
  muscleGroup?: string,
  exerciseName?: string,
): MuscleGroupId | null {
  const rawMuscle = muscleGroup?.trim().toLowerCase() ?? '';
  const fromMuscle = classifyMuscleGroupLabel(rawMuscle);
  if (fromMuscle) {
    return fromMuscle;
  }

  const rawName = exerciseName?.trim().toLowerCase() ?? '';
  return classifyExerciseNameToMuscleGroup(rawName);
}

function roundVolumeSets(value: number): number {
  return Number(value.toFixed(1));
}

export interface CalculateWeeklyMuscleVolumeInput {
  weekStartISO: string;
  weightLogs: WeightSessionLog[];
  cycleWeek?: CycleWeek;
  activeCyclePhase?: CyclePhaseId | null;
  isCycleDeloadWeek?: boolean;
  targetVolumeBand?: { min: number; max: number };
}

export function calculateWeeklyMuscleVolume(
  input: CalculateWeeklyMuscleVolumeInput,
): MuscleVolumeSummary[] {
  const {
    weekStartISO,
    weightLogs,
    cycleWeek = 1,
    activeCyclePhase = null,
    isCycleDeloadWeek = false,
    targetVolumeBand,
  } = input;
  const isDeloadWeek = activeCyclePhase
    ? activeCyclePhase === 'resensitization_recovery' || isCycleDeloadWeek
    : cycleWeek === 6;
  const weekEndISO = addIsoDays(weekStartISO, 6);
  const startDays = parseIsoDateToUtcDays(weekStartISO);
  const endDays = parseIsoDateToUtcDays(weekEndISO);

  const plannedByMuscle: Record<MuscleGroupId, number> = {
    chest: 0,
    back: 0,
    quads: 0,
    posterior_chain: 0,
    shoulders_arms: 0,
    functional_core: 0,
  };

  for (const dayKey of DAY_ORDER) {
    const day = ROUTINE_DAYS[dayKey];
    for (const ex of day.exercises) {
      if (isDeloadWeek && ex.role === 'backoff') continue;
      const effectiveSets = isDeloadWeek
        ? ex.role === 'top'
          ? 1
          : clamp(Math.round(ex.sets * 0.5), 1, 2)
        : ex.sets;

      for (const primary of ex.primaryMuscles) {
        plannedByMuscle[primary] += effectiveSets;
      }
      for (const secondary of ex.secondaryMuscles) {
        plannedByMuscle[secondary] += effectiveSets * 0.5;
      }
    }
  }

  const completedByMuscle: Record<MuscleGroupId, number> = {
    chest: 0,
    back: 0,
    quads: 0,
    posterior_chain: 0,
    shoulders_arms: 0,
    functional_core: 0,
  };

  for (const log of weightLogs) {
    const logDays = parseIsoDateToUtcDays(log.dateISO);
    if (logDays < startDays || logDays > endDays) continue;

    for (const exLog of log.exercises) {
      const completedWorkingSets = exLog.sets.filter(
        (s) => s.completed && !s.isWarmup,
      ).length;
      if (completedWorkingSets <= 0) continue;

      const def = findExerciseById(exLog.exerciseId);
      if (def) {
        for (const primary of def.primaryMuscles) {
          completedByMuscle[primary] += completedWorkingSets;
        }
        for (const secondary of def.secondaryMuscles) {
          completedByMuscle[secondary] += completedWorkingSets * 0.5;
        }
        continue;
      }

      const inferredMuscle = resolveMuscleGroupId(
        exLog.muscleGroup,
        exLog.alternativeName ?? exLog.exerciseName,
      );
      if (inferredMuscle) {
        completedByMuscle[inferredMuscle] += completedWorkingSets;
      }
    }
  }

  const resolvedBand = targetVolumeBand
    ? targetVolumeBand
    : activeCyclePhase
      ? getMesocycleVolumeBand(activeCyclePhase, isCycleDeloadWeek)
      : null;

  return MUSCLE_GROUP_ORDER.map((muscleGroup) => {
    const baseTarget = WEEKLY_VOLUME_TARGETS[muscleGroup];
    const targetMinSets = resolvedBand
      ? resolvedBand.min
      : isDeloadWeek
        ? Math.max(1, Math.round(baseTarget.min * 0.5))
        : baseTarget.min;
    const targetMaxSets = resolvedBand
      ? resolvedBand.max
      : isDeloadWeek
        ? Math.max(2, Math.round(baseTarget.max * 0.5))
        : baseTarget.max;
    const completedSets = roundVolumeSets(completedByMuscle[muscleGroup]);
    const plannedSets = roundVolumeSets(plannedByMuscle[muscleGroup]);

    const status: MuscleVolumeSummary['status'] =
      completedSets < targetMinSets
        ? 'below'
        : completedSets > targetMaxSets
          ? 'high'
          : 'optimal';

    return {
      muscleGroup,
      label: MUSCLE_GROUP_LABELS[muscleGroup],
      completedSets,
      plannedSets,
      targetMinSets,
      targetMaxSets,
      status,
    };
  });
}
