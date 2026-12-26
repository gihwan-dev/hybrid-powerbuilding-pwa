import { z } from 'zod';
import { clamp, roundToGymIncrement } from './math';
import { findExerciseById } from './routine-model-a';
import type {
  DayKey,
  PrescribedExercise,
  PrescribedSession,
  ProgressionTone,
  TrainingProgram,
  WeightSessionLog,
} from './types';

const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;

const AiIsoDateSchema = z
  .string()
  .regex(isoDatePattern)
  .refine((value) => {
    const [yStr, mStr, dStr] = value.split('-');
    const year = Number(yStr);
    const month = Number(mStr);
    const day = Number(dStr);
    const date = new Date(Date.UTC(year, month - 1, day));
    return (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
    );
  }, '유효한 날짜 형식(YYYY-MM-DD)이 아니에요');

const AiDayKeySchema = z.enum([
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
]) satisfies z.ZodType<DayKey>;

export const AiExerciseOverrideSchema = z.object({
  exerciseId: z.string().min(1),
  weightKg: z.number().finite().min(0).optional(),
  weightDeltaKg: z.number().finite().optional(),
  sets: z.number().int().min(1).max(12).optional(),
  reps: z.number().int().min(1).max(100).optional(),
  repsMin: z.number().int().min(1).max(100).optional(),
  repsMax: z.number().int().min(1).max(100).optional(),
  rpe: z.number().finite().min(1).max(10).optional(),
  targetRirMin: z.number().finite().min(0).max(10).optional(),
  targetRirMax: z.number().finite().min(0).max(10).optional(),
  useAlternative: z.boolean().optional(),
  replaceExerciseId: z.string().min(1).optional(),
  exerciseName: z.string().min(1).optional(),
  deload: z.boolean().optional(),
  intensityNote: z.string().optional(),
  reason: z.string().min(1),
});

export const AiSessionOverrideSchema = z
  .object({
    targetDateISO: AiIsoDateSchema.optional(),
    dayKey: AiDayKeySchema.optional(),
    templateId: z.string().min(1).optional(),
    suggestedTemplateId: z.string().min(1).optional(),
    deload: z.boolean().optional(),
    intensityNote: z.string().optional(),
    reason: z.string().min(1),
    exerciseOverrides: z.array(AiExerciseOverrideSchema).default([]),
  })
  .refine(
    (item) => Boolean(item.targetDateISO || item.dayKey || item.templateId),
    'targetDateISO, dayKey, templateId 중 하나 이상이 필요해요',
  );

export const AiPlanSchema = z.object({
  schemaVersion: z.literal(1),
  revision: z.string().min(1),
  generatedAt: z.string().min(1),
  basedOnLogDate: AiIsoDateSchema.nullable(),
  summary: z.string().min(1),
  coachingNote: z.string().optional(),
  sessionOverrides: z.array(AiSessionOverrideSchema).default([]),
});

export const AiPlanFetchStatusSchema = z.enum([
  'none',
  'loaded',
  'not_found',
  'error',
]);

export const SyncMetaSchema = z.object({
  pendingLogDates: z.array(AiIsoDateSchema).default([]),
  pendingRequestDates: z.array(AiIsoDateSchema).default([]),
  profileDirty: z.boolean().default(false),
  lastPushAt: z.string().nullable().default(null),
  lastPullAt: z.string().nullable().default(null),
  lastAiPlanAppliedAt: z.string().nullable().default(null),
  lastAiPlanStatus: AiPlanFetchStatusSchema.default('none'),
  lastAiCoachAppliedAt: z.string().nullable().default(null),
  lastAiCoachStatus: AiPlanFetchStatusSchema.default('none'),
  lastError: z.string().nullable().default(null),
});

export type AiExerciseOverride = z.infer<typeof AiExerciseOverrideSchema>;
export type AiSessionOverride = z.infer<typeof AiSessionOverrideSchema>;
export type AiPlan = z.infer<typeof AiPlanSchema>;
export type AiPlanFetchStatus = z.infer<typeof AiPlanFetchStatusSchema>;
export type SyncMeta = z.infer<typeof SyncMetaSchema>;

export const DEFAULT_SYNC_META: SyncMeta = {
  pendingLogDates: [],
  pendingRequestDates: [],
  profileDirty: false,
  lastPushAt: null,
  lastPullAt: null,
  lastAiPlanAppliedAt: null,
  lastAiPlanStatus: 'none',
  lastAiCoachAppliedAt: null,
  lastAiCoachStatus: 'none',
  lastError: null,
};

export interface MatchAiOverrideTarget {
  dateISO: string;
  dayKey: DayKey;
  templateId?: string;
}

function scoreOverrideMatch(
  override: AiSessionOverride,
  target: MatchAiOverrideTarget,
): number {
  if (override.targetDateISO && override.targetDateISO !== target.dateISO) {
    return -1;
  }
  if (override.dayKey && override.dayKey !== target.dayKey) {
    return -1;
  }
  if (override.templateId && override.templateId !== target.templateId) {
    return -1;
  }

  let score = 0;
  if (override.targetDateISO) score += 100;
  if (override.templateId) score += 20;
  if (override.dayKey) score += 10;
  return score;
}

export function findMatchingAiSessionOverride(
  aiPlan: AiPlan | null,
  target: MatchAiOverrideTarget,
): AiSessionOverride | null {
  if (!aiPlan || aiPlan.sessionOverrides.length === 0) {
    return null;
  }

  let best: AiSessionOverride | null = null;
  let bestScore = -1;

  for (const override of aiPlan.sessionOverrides) {
    const score = scoreOverrideMatch(override, target);
    if (score > bestScore) {
      best = override;
      bestScore = score;
    }
  }

  return best;
}

export interface ActiveSessionLockCheck {
  dateISO: string;
  dayKey: DayKey;
  exercises: Array<{
    sets: Array<{ completed: boolean; skipped: boolean }>;
  }>;
}

export function hasRecordedSetInSession(
  activeSession: ActiveSessionLockCheck | null,
): boolean {
  if (!activeSession) return false;
  return activeSession.exercises.some((ex) =>
    ex.sets.some((set) => set.completed || set.skipped),
  );
}

export interface SessionLockInput {
  dateISO: string;
  dayKey: DayKey;
  templateId?: string;
  weightLogs: WeightSessionLog[];
  activeSession: ActiveSessionLockCheck | null;
}

/**
 * Returns true if the target session already has a completed log or at least
 * one recorded set in the active session, so AI overrides must never overwrite it.
 */
export function isSessionLockedForAiOverride(input: SessionLockInput): boolean {
  const { dateISO, dayKey, templateId, weightLogs, activeSession } = input;

  const alreadyCompleted = weightLogs.some(
    (log) =>
      log.dateISO === dateISO &&
      (log.dayKey === dayKey ||
        (templateId !== undefined && log.templateId === templateId)),
  );
  if (alreadyCompleted) {
    return true;
  }

  if (
    activeSession &&
    activeSession.dateISO === dateISO &&
    hasRecordedSetInSession(activeSession)
  ) {
    return true;
  }

  return false;
}

export function resolveAiSuggestedTemplateId(
  override: AiSessionOverride | null,
  program: TrainingProgram,
  hasUserLiftChoice: boolean,
): string | undefined {
  if (!override?.suggestedTemplateId || hasUserLiftChoice) {
    return undefined;
  }
  const found = program.templates.find(
    (t) => t.id === override.suggestedTemplateId,
  );
  return found?.id;
}

export interface AppliedAiSessionResult {
  session: PrescribedSession;
  applied: boolean;
  adjustedExerciseIds: string[];
  changeHighlights: string[];
}

function formatWeightCompact(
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

function applySingleExerciseOverride(
  exercise: PrescribedExercise,
  exOverride: AiExerciseOverride | undefined,
  sessionDeload: boolean,
  sessionReason: string,
): { exercise: PrescribedExercise; changed: boolean; highlight: string | null } {
  if (!exOverride && !sessionDeload) {
    return { exercise, changed: false, highlight: null };
  }

  let activeName = exercise.activeName;
  let usedAlternative = exercise.usedAlternative;
  let activeEquipment = exercise.activeEquipment;
  let activeUnit = exercise.activeUnit;
  let prescribedWeightKg = exercise.prescribedWeightKg;
  let sets = exercise.sets;
  let repsMin = exercise.repsMin;
  let repsMax = exercise.repsMax;
  let targetRirMin = exercise.targetRirMin;
  let targetRirMax = exercise.targetRirMax;

  const isDeload = Boolean(exOverride?.deload || sessionDeload);

  if (exOverride) {
    if (exOverride.useAlternative && exercise.definition.alternative) {
      const alt = exercise.definition.alternative;
      activeName = exOverride.exerciseName ?? alt.name;
      usedAlternative = true;
      activeEquipment = alt.equipment;
      activeUnit = alt.unit ?? exercise.definition.unit;
      if (
        exOverride.weightKg === undefined &&
        exOverride.weightDeltaKg === undefined
      ) {
        prescribedWeightKg = alt.defaultWeightKg;
      }
    } else if (exOverride.replaceExerciseId) {
      const replacement = findExerciseById(exOverride.replaceExerciseId);
      usedAlternative = true;
      if (replacement) {
        activeName = exOverride.exerciseName ?? replacement.name;
        activeEquipment = replacement.equipment;
        activeUnit = replacement.unit;
        if (
          exOverride.weightKg === undefined &&
          exOverride.weightDeltaKg === undefined
        ) {
          prescribedWeightKg = replacement.defaultWeightKg;
        }
      } else {
        activeName = exOverride.exerciseName ?? exOverride.replaceExerciseId;
      }
    } else if (exOverride.exerciseName) {
      activeName = exOverride.exerciseName;
      usedAlternative = true;
    }

    if (exOverride.weightKg !== undefined) {
      prescribedWeightKg = exOverride.weightKg;
    } else if (exOverride.weightDeltaKg !== undefined) {
      const baseWeightForDelta =
        exercise.preMesocycleWeightKg ?? prescribedWeightKg;
      prescribedWeightKg = Math.max(
        0,
        baseWeightForDelta + exOverride.weightDeltaKg,
      );
    }

    if (exOverride.sets !== undefined) {
      sets = exOverride.sets;
    } else if (isDeload && !exercise.isDeloadAdjusted) {
      sets =
        exercise.definition.role === 'top'
          ? 1
          : clamp(Math.round(exercise.sets * 0.5), 1, 2);
    }

    if (exOverride.repsMin !== undefined || exOverride.repsMax !== undefined) {
      const nextMin = exOverride.repsMin ?? exOverride.repsMax ?? repsMin;
      const nextMax = exOverride.repsMax ?? exOverride.repsMin ?? repsMax;
      repsMin = Math.min(nextMin, nextMax);
      repsMax = Math.max(nextMin, nextMax);
    } else if (exOverride.reps !== undefined) {
      repsMin = exOverride.reps;
      repsMax = exOverride.reps;
    }

    if (
      exOverride.targetRirMin !== undefined ||
      exOverride.targetRirMax !== undefined
    ) {
      const nextMin =
        exOverride.targetRirMin ?? exOverride.targetRirMax ?? targetRirMin;
      const nextMax =
        exOverride.targetRirMax ?? exOverride.targetRirMin ?? targetRirMax;
      targetRirMin = Math.min(nextMin, nextMax);
      targetRirMax = Math.max(nextMin, nextMax);
    } else if (exOverride.rpe !== undefined) {
      const derivedRir = clamp(Number((10 - exOverride.rpe).toFixed(1)), 0, 10);
      targetRirMin = derivedRir;
      targetRirMax = derivedRir;
    }
  } else if (isDeload && !exercise.isDeloadAdjusted) {
    sets =
      exercise.definition.role === 'top'
        ? 1
        : clamp(Math.round(exercise.sets * 0.5), 1, 2);
  }

  prescribedWeightKg = roundToGymIncrement(
    prescribedWeightKg,
    activeEquipment,
    activeUnit,
  );

  let tone: ProgressionTone = exercise.progressionTone;
  if (isDeload) {
    tone = 'deload';
  } else if (prescribedWeightKg > exercise.prescribedWeightKg) {
    tone = 'increase';
  } else if (prescribedWeightKg < exercise.prescribedWeightKg) {
    tone = 'decrease';
  } else {
    tone = 'hold';
  }

  const badge = isDeload ? 'AI 디로드' : 'AI 조정';
  const reason = exOverride?.reason ?? sessionReason;
  const intensityNote = exOverride?.intensityNote;

  const repText =
    repsMin === repsMax ? `${repsMin}회` : `${repsMin}~${repsMax}회`;
  const detailText =
    activeUnit === 'kg_meters'
      ? `${formatWeightCompact(prescribedWeightKg, activeUnit)} ${sets}세트`
      : `${formatWeightCompact(prescribedWeightKg, activeUnit)} ${sets}세트 × ${repText}`;

  return {
    exercise: {
      ...exercise,
      activeName,
      usedAlternative,
      activeEquipment,
      activeUnit,
      prescribedWeightKg,
      sets,
      repsMin,
      repsMax,
      targetRirMin,
      targetRirMax,
      progressionBadge: badge,
      progressionTone: tone,
      progressionReason: reason,
      isDeloadAdjusted: exercise.isDeloadAdjusted || isDeload,
      aiAdjustmentReason: reason,
      ...(intensityNote ? { aiIntensityNote: intensityNote } : {}),
    },
    changed: true,
    highlight: `${activeName} ${detailText}`,
  };
}

export function applyAiSessionOverride(
  prescribed: PrescribedSession,
  override: AiSessionOverride,
): AppliedAiSessionResult {
  const overrideMap = new Map<string, AiExerciseOverride>();
  for (const item of override.exerciseOverrides) {
    overrideMap.set(item.exerciseId, item);
  }

  const sessionDeload = Boolean(override.deload);
  const adjustedExerciseIds: string[] = [];
  const changeHighlights: string[] = [];

  const nextExercises = prescribed.exercises.map((exercise) => {
    const exOverride = overrideMap.get(exercise.definition.id);
    const result = applySingleExerciseOverride(
      exercise,
      exOverride,
      sessionDeload,
      override.reason,
    );
    if (result.changed) {
      adjustedExerciseIds.push(exercise.definition.id);
      if (result.highlight) {
        changeHighlights.push(result.highlight);
      }
    }
    return result.exercise;
  });

  const applied =
    adjustedExerciseIds.length > 0 ||
    sessionDeload ||
    Boolean(override.intensityNote) ||
    Boolean(override.suggestedTemplateId);

  return {
    session: {
      ...prescribed,
      isDeloadWeek: prescribed.isDeloadWeek || sessionDeload,
      exercises: nextExercises,
    },
    applied,
    adjustedExerciseIds,
    changeHighlights,
  };
}
