import { z } from 'zod';
import { addIsoDays, diffIsoDays } from './fatigue-engine';
import {
  clamp,
  isPlateLoaded,
  roundTo2_5,
  roundTo5,
  roundToGymIncrement,
} from './math';
import { calculateBackoffWeight } from './progression-engine';
import type {
  PrescribedExercise,
  PrescribedSession,
  ProgressionTone,
} from './types';

const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;

const MesocycleIsoDateSchema = z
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

export const CYCLE_PHASE_ORDER = [
  'hypertrophy',
  'strength',
  'functional_conditioning',
  'cut_retention',
  'resensitization_recovery',
] as const;

export type CyclePhaseId = (typeof CYCLE_PHASE_ORDER)[number];

export type MesocycleStartedBy = 'default' | 'manual' | 'ai_proposal';

export const CyclePhaseIdSchema = z.enum(
  CYCLE_PHASE_ORDER,
) satisfies z.ZodType<CyclePhaseId>;

export const MesocycleStartedBySchema = z.enum([
  'default',
  'manual',
  'ai_proposal',
]) satisfies z.ZodType<MesocycleStartedBy>;

export const ActiveMesocycleSchema = z.object({
  id: z.string().min(1),
  phase: CyclePhaseIdSchema,
  startDateISO: MesocycleIsoDateSchema,
  plannedWeeks: z.number().int().min(1).max(8),
  startedBy: MesocycleStartedBySchema,
  proposalId: z.string().min(1).optional(),
  reason: z.string().min(1),
});

export const MesocycleHistoryEntrySchema = z.object({
  id: z.string().min(1),
  phase: CyclePhaseIdSchema,
  startDateISO: MesocycleIsoDateSchema,
  endDateISO: MesocycleIsoDateSchema,
  plannedWeeks: z.number().int().min(1).max(8),
  completedWeeks: z.number().int().min(0).max(52),
  proposalId: z.string().min(1).optional(),
  summaryNote: z.string().optional(),
});

export const AiCycleWeeklyAdjustmentsSchema = z.object({
  repRange: z.string().min(1),
  rirTarget: z.string().min(1),
  volumeBand: z.string().min(1),
  hiitPerWeek: z.string().min(1),
  dietAlignment: z.string().min(1),
});

export const AiCycleAlternativeSchema = z.object({
  phase: CyclePhaseIdSchema,
  title: z.string().min(1),
  whenToPick: z.string().min(1),
});

export const AiCycleProposalSchema = z.object({
  proposalId: z.string().min(1),
  createdAt: z.string().min(1),
  recommendedPhase: CyclePhaseIdSchema,
  plannedWeeks: z.number().int().min(1).max(8),
  title: z.string().min(1),
  rationaleMetrics: z.array(z.string().min(1)).default([]),
  weeklyAdjustments: AiCycleWeeklyAdjustmentsSchema,
  alternatives: z.array(AiCycleAlternativeSchema).default([]),
  cautionNote: z.string().nullish(),
  expiresAt: z.string().nullish(),
});

export type ActiveMesocycle = z.infer<typeof ActiveMesocycleSchema>;
export type MesocycleHistoryEntry = z.infer<typeof MesocycleHistoryEntrySchema>;
export type AiCycleWeeklyAdjustments = z.infer<
  typeof AiCycleWeeklyAdjustmentsSchema
>;
export type AiCycleAlternative = z.infer<typeof AiCycleAlternativeSchema>;
export type AiCycleProposal = z.infer<typeof AiCycleProposalSchema>;

export interface CyclePhaseDefinition {
  id: CyclePhaseId;
  label: string;
  shortLabel: string;
  defaultWeeks: number;
  recommendedWeeksLabel: string;
  summary: string;
  repRangeLabel: string;
  rirTargetLabel: string;
  volumeBand: { min: number; max: number };
  volumeBandLabel: string;
  hiitPerWeekLabel: string;
  dietAlignment: string;
}

export const CYCLE_PHASE_META: Record<CyclePhaseId, CyclePhaseDefinition> = {
  hypertrophy: {
    id: 'hypertrophy',
    label: '근비대 축적',
    shortLabel: '근비대 축적',
    defaultWeeks: 5,
    recommendedWeeksLabel: '5주 (4주 과부하 + 1주 디로드)',
    summary: '주력 6~12회 범위와 충분한 주간 세트로 근육량을 쌓아요',
    repRangeLabel: '주력 6~12회',
    rirTargetLabel: 'RIR 1~3',
    volumeBand: { min: 10, max: 16 },
    volumeBandLabel: '10~16세트',
    hiitPerWeekLabel: '주 0~1회',
    dietAlignment: '유지~소폭 증량 식단과 충분한 단백질',
  },
  strength: {
    id: 'strength',
    label: '스트렝스 전환',
    shortLabel: '스트렝스 전환',
    defaultWeeks: 4,
    recommendedWeeksLabel: '4주',
    summary: '고중량 탑세트 1~5회와 백오프 4~6회로 최대 근력을 끌어올려요',
    repRangeLabel: '탑 1~5회 / 백오프 4~6회',
    rirTargetLabel: 'RIR 1~3',
    volumeBand: { min: 8, max: 12 },
    volumeBandLabel: '8~12세트',
    hiitPerWeekLabel: '주 0~1회',
    dietAlignment: '유지 식단과 훈련 전후 탄수화물 확보',
  },
  functional_conditioning: {
    id: 'functional_conditioning',
    label: '기능성 컨디셔닝',
    shortLabel: '기능성 컨디셔닝',
    defaultWeeks: 4,
    recommendedWeeksLabel: '4주',
    summary: '바벨은 유지 볼륨으로 줄이고 단측, 캐리, 코어와 심폐 능력을 키워요',
    repRangeLabel: '바벨 유지 / 단측 및 코어 강조',
    rirTargetLabel: 'RIR 2~3',
    volumeBand: { min: 6, max: 10 },
    volumeBandLabel: '6~10세트',
    hiitPerWeekLabel: '주 2~3회',
    dietAlignment: '유지 식단과 충분한 수분 및 탄수화물 보충',
  },
  cut_retention: {
    id: 'cut_retention',
    label: '감량 근보존',
    shortLabel: '감량 근보존',
    defaultWeeks: 4,
    recommendedWeeksLabel: '4주',
    summary: '탑세트 중량은 지키고 백오프와 보조 볼륨을 절제해 근육을 보존해요',
    repRangeLabel: '탑세트 3~6회 중량 유지',
    rirTargetLabel: 'RIR 2',
    volumeBand: { min: 8, max: 10 },
    volumeBandLabel: '8~10세트',
    hiitPerWeekLabel: '저충격 주 1~2회',
    dietAlignment: '완만한 감량 식단과 높은 단백질 유지',
  },
  resensitization_recovery: {
    id: 'resensitization_recovery',
    label: '디로드 및 관절 회복',
    shortLabel: '디로드 회복',
    defaultWeeks: 2,
    recommendedWeeksLabel: '1~2주',
    summary: '세트 40~50% 축소와 중량 10% 완화로 피로와 관절 부담을 풀어요',
    repRangeLabel: '가벼운 강도 (-10%)',
    rirTargetLabel: 'RIR 3~4',
    volumeBand: { min: 5, max: 7 },
    volumeBandLabel: '5~7세트',
    hiitPerWeekLabel: '가벼운 회복 위주',
    dietAlignment: '유지 식단과 충분한 수면 및 회복',
  },
};

export const MESOCYCLE_WEEK_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

export interface MesocycleProgress {
  phase: CyclePhaseId;
  label: string;
  shortLabel: string;
  startDateISO: string;
  endDateISO: string;
  plannedWeeks: number;
  currentWeek: number;
  elapsedDays: number;
  daysRemaining: number;
  progressPct: number;
  isDeloadWeek: boolean;
  isCompletionWindow: boolean;
  isCompleted: boolean;
}

export function formatLocalIsoDate(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getMesocycleProgress(
  cycle: ActiveMesocycle,
  referenceDateISO: string = formatLocalIsoDate(),
): MesocycleProgress {
  const meta = CYCLE_PHASE_META[cycle.phase];
  const totalDays = cycle.plannedWeeks * 7;
  const endDateISO = addIsoDays(cycle.startDateISO, totalDays - 1);
  const rawElapsedDays = diffIsoDays(cycle.startDateISO, referenceDateISO);
  const elapsedDays = Math.max(0, rawElapsedDays);
  const rawWeek = Math.floor(elapsedDays / 7) + 1;
  const currentWeek = clamp(rawWeek, 1, cycle.plannedWeeks);
  const daysRemaining = Math.max(0, diffIsoDays(referenceDateISO, endDateISO));
  const isCompleted = diffIsoDays(endDateISO, referenceDateISO) > 0;
  const isCompletionWindow =
    rawElapsedDays >= 0 &&
    (isCompleted || currentWeek >= cycle.plannedWeeks || daysRemaining <= 6);
  const isDeloadWeek =
    cycle.phase === 'resensitization_recovery' ||
    (cycle.phase === 'hypertrophy' &&
      cycle.plannedWeeks >= 5 &&
      currentWeek === cycle.plannedWeeks);

  const completedDayCount =
    rawElapsedDays < 0 ? 0 : Math.min(elapsedDays + 1, totalDays);
  const progressPct = clamp(
    Math.round((completedDayCount / totalDays) * 100),
    0,
    100,
  );

  return {
    phase: cycle.phase,
    label: meta.label,
    shortLabel: meta.shortLabel,
    startDateISO: cycle.startDateISO,
    endDateISO,
    plannedWeeks: cycle.plannedWeeks,
    currentWeek,
    elapsedDays,
    daysRemaining,
    progressPct,
    isDeloadWeek,
    isCompletionWindow,
    isCompleted,
  };
}

export function computeCompletedCycleWeeks(
  startDateISO: string,
  endDateISO: string,
): number {
  const elapsedDays = Math.max(0, diffIsoDays(startDateISO, endDateISO));
  if (elapsedDays === 0) return 0;
  return clamp(Math.floor((elapsedDays + 1) / 7), 0, 52);
}

export function getMesocycleVolumeBand(
  phase: CyclePhaseId,
  isDeloadWeek: boolean = false,
): { min: number; max: number } {
  const base = CYCLE_PHASE_META[phase].volumeBand;
  if (isDeloadWeek && phase !== 'resensitization_recovery') {
    return {
      min: Math.max(1, Math.round(base.min * 0.5)),
      max: Math.max(2, Math.round(base.max * 0.5)),
    };
  }
  return { min: base.min, max: base.max };
}

export function isCycleProposalExpired(
  proposal: AiCycleProposal,
  referenceDateISO: string,
  nowMs: number = Date.now(),
): boolean {
  if (!proposal.expiresAt) return false;
  const trimmed = proposal.expiresAt.trim();
  if (!trimmed) return false;

  if (isoDatePattern.test(trimmed)) {
    return diffIsoDays(trimmed, referenceDateISO) > 0;
  }

  const parsedMs = Date.parse(trimmed);
  if (Number.isFinite(parsedMs)) {
    return nowMs > parsedMs;
  }

  return false;
}

export function isCycleProposalActive(
  proposal: AiCycleProposal | undefined,
  dismissedProposalIds: readonly string[],
  activeCycle: ActiveMesocycle | null,
  referenceDateISO: string,
  cycleHistory: readonly MesocycleHistoryEntry[] = [],
  nowMs: number = Date.now(),
): boolean {
  if (!proposal) return false;
  if (dismissedProposalIds.includes(proposal.proposalId)) return false;
  if (activeCycle?.proposalId === proposal.proposalId) return false;
  if (cycleHistory.some((entry) => entry.proposalId === proposal.proposalId)) {
    return false;
  }
  if (isCycleProposalExpired(proposal, referenceDateISO, nowMs)) return false;
  return true;
}

function roundReducedWeightToGymIncrement(
  weightKg: number,
  equipment: PrescribedExercise['activeEquipment'],
  unit: PrescribedExercise['activeUnit'],
): number {
  if (!Number.isFinite(weightKg) || weightKg <= 0) return 0;
  const reduced = Math.max(0, weightKg * 0.9);
  if (isPlateLoaded(equipment, unit)) {
    return roundTo5(reduced);
  }
  return roundTo2_5(reduced);
}

function applyRecoveryAdjustment(
  exercise: PrescribedExercise,
  badge: string,
  reason: string,
): PrescribedExercise {
  const nextSets = Math.max(1, Math.round(exercise.sets * 0.5));
  const nextWeight = roundReducedWeightToGymIncrement(
    exercise.prescribedWeightKg,
    exercise.activeEquipment,
    exercise.activeUnit,
  );
  const nextRirMin = exercise.skipRir ? exercise.targetRirMin : 3;
  const nextRirMax = exercise.skipRir ? exercise.targetRirMax : 4;

  return {
    ...exercise,
    preMesocycleWeightKg:
      exercise.preMesocycleWeightKg ?? exercise.prescribedWeightKg,
    preMesocycleSets: exercise.preMesocycleSets ?? exercise.sets,
    prescribedWeightKg: nextWeight,
    sets: nextSets,
    targetRirMin: nextRirMin,
    targetRirMax: nextRirMax,
    progressionBadge: badge,
    progressionTone: 'deload',
    progressionReason: reason,
    isDeloadAdjusted: true,
    mesocycleBadge: badge,
    mesocycleReason: reason,
  };
}

function applyPhaseToExercise(
  exercise: PrescribedExercise,
  phase: CyclePhaseId,
  isBlockDeloadWeek: boolean,
  adjustedTopWeights: Map<string, number>,
): PrescribedExercise {
  if (phase === 'resensitization_recovery') {
    return applyRecoveryAdjustment(
      exercise,
      '회복 디로드',
      '디로드 및 관절 회복 블록에 맞춰 세트를 줄이고 중량을 약 10% 완화했어요 (RIR 3~4)',
    );
  }

  if (phase === 'hypertrophy' && isBlockDeloadWeek) {
    return applyRecoveryAdjustment(
      exercise,
      '근비대 디로드',
      '근비대 축적 마지막 주 디로드로 세트를 줄이고 중량을 약 10% 낮췄어요 (RIR 3~4)',
    );
  }

  const role = exercise.definition.role;

  if (phase === 'hypertrophy') {
    if (exercise.skipRir) {
      return exercise;
    }

    if (role === 'top') {
      const badge = '근비대 탑세트';
      const reason =
        '근비대 축적 블록에 맞춰 주력 반복을 6~8회, RIR 1~2로 맞춰요';
      return {
        ...exercise,
        repsMin: 6,
        repsMax: 8,
        targetRirMin: 1,
        targetRirMax: 2,
        mesocycleBadge: badge,
        mesocycleReason: reason,
      };
    }

    if (role === 'backoff') {
      const nextSets = clamp(exercise.sets + 1, 2, 5);
      const badge = '근비대 +1세트';
      const reason =
        '근비대 축적 블록에 맞춰 백오프를 1세트 늘리고 8~10회, RIR 1~3으로 진행해요';
      return {
        ...exercise,
        sets: nextSets,
        repsMin: 8,
        repsMax: 10,
        targetRirMin: 1,
        targetRirMax: 3,
        mesocycleBadge: badge,
        mesocycleReason: reason,
      };
    }

    const nextRepsMin = clamp(Math.max(exercise.repsMin, 8), 6, 12);
    const nextRepsMax = clamp(Math.max(exercise.repsMax, 12), nextRepsMin, 12);
    const badge = '근비대 볼륨';
    const reason =
      '근비대 축적 블록에 맞춰 보조 종목을 8~12회, RIR 1~2 범위로 진행해요';
    return {
      ...exercise,
      repsMin: nextRepsMin,
      repsMax: nextRepsMax,
      targetRirMin: 1,
      targetRirMax: 2,
      mesocycleBadge: badge,
      mesocycleReason: reason,
    };
  }

  if (phase === 'strength') {
    if (exercise.skipRir) {
      return exercise;
    }

    if (role === 'top') {
      const badge = '스트렝스 탑세트';
      const reason =
        '스트렝스 전환 블록에 맞춰 탑세트를 1~5회, RIR 1~3으로 집중해요';
      return {
        ...exercise,
        repsMin: 1,
        repsMax: 5,
        targetRirMin: 1,
        targetRirMax: 3,
        mesocycleBadge: badge,
        mesocycleReason: reason,
      };
    }

    if (role === 'backoff') {
      const badge = '스트렝스 백오프';
      const reason =
        '스트렝스 전환 블록에 맞춰 백오프를 4~6회, RIR 1~3으로 조절해요';
      return {
        ...exercise,
        sets: clamp(exercise.sets, 2, 3),
        repsMin: 4,
        repsMax: 6,
        targetRirMin: 1,
        targetRirMax: 3,
        mesocycleBadge: badge,
        mesocycleReason: reason,
      };
    }

    const nextSets = Math.max(2, exercise.sets - 1);
    const badge = '스트렝스 보조 절제';
    const reason =
      '스트렝스 블록에서는 주력 리프트 회복을 위해 보조 볼륨을 줄여요';
    return {
      ...exercise,
      sets: nextSets,
      targetRirMin: 2,
      targetRirMax: 3,
      mesocycleBadge: badge,
      mesocycleReason: reason,
    };
  }

  if (phase === 'functional_conditioning') {
    const isFunctionalEmphasis =
      role === 'carry' ||
      exercise.definition.primaryMuscles.includes('functional_core') ||
      exercise.activeUnit === 'kg_per_hand';

    if (isFunctionalEmphasis) {
      const nextSets = clamp(exercise.sets + 1, 2, 5);
      const badge = '기능성 강조 +1세트';
      const reason =
        '기능성 컨디셔닝 블록에 맞춰 단측, 캐리, 코어 볼륨을 1세트 더 쌓아요';
      return {
        ...exercise,
        sets: nextSets,
        ...(exercise.skipRir ? {} : { targetRirMin: 2, targetRirMax: 3 }),
        mesocycleBadge: badge,
        mesocycleReason: reason,
      };
    }

    const isBarbellOrMain =
      role === 'top' ||
      role === 'backoff' ||
      exercise.activeEquipment === 'barbell' ||
      exercise.activeEquipment === 'trapbar';

    if (isBarbellOrMain) {
      const nextSets = role === 'top' ? 1 : Math.max(1, exercise.sets - 1);
      const badge = '바벨 유지 볼륨';
      const reason =
        '기능성 컨디셔닝 블록에서는 바벨 세트를 줄이고 RIR 2~3으로 근력을 유지해요';
      return {
        ...exercise,
        sets: nextSets,
        ...(exercise.skipRir ? {} : { targetRirMin: 2, targetRirMax: 3 }),
        mesocycleBadge: badge,
        mesocycleReason: reason,
      };
    }

    const nextSets = Math.max(2, exercise.sets - 1);
    const badge = '컨디셔닝 균형';
    const reason =
      '컨디셔닝 피로를 고려해 보조 볼륨을 줄이고 RIR 2~3으로 조절해요';
    return {
      ...exercise,
      sets: nextSets,
      ...(exercise.skipRir ? {} : { targetRirMin: 2, targetRirMax: 3 }),
      mesocycleBadge: badge,
      mesocycleReason: reason,
    };
  }

  // cut_retention
  if (exercise.skipRir) {
    return exercise;
  }

  if (role === 'top') {
    const badge = '감량 중량 유지';
    const shouldHoldPreviousWeight =
      exercise.progressionTone === 'increase' &&
      exercise.previousWeightKg !== undefined;
    const heldWeightKg = shouldHoldPreviousWeight
      ? roundToGymIncrement(
          exercise.previousWeightKg!,
          exercise.activeEquipment,
          exercise.activeUnit,
        )
      : exercise.prescribedWeightKg;
    if (heldWeightKg !== exercise.prescribedWeightKg) {
      adjustedTopWeights.set(exercise.definition.id, heldWeightKg);
    }
    const reason = shouldHoldPreviousWeight
      ? '감량 근보존 블록에서는 무리한 증량 대신 직전 탑세트 중량을 유지하고 3~6회, RIR 2로 진행해요'
      : '감량 근보존 블록에서는 탑세트 중량을 유지하고 3~6회, RIR 2로 진행해요';
    const nextTone: ProgressionTone =
      exercise.progressionTone === 'increase'
        ? 'hold'
        : exercise.progressionTone;
    return {
      ...exercise,
      preMesocycleWeightKg:
        exercise.preMesocycleWeightKg ?? exercise.prescribedWeightKg,
      preMesocycleSets: exercise.preMesocycleSets ?? exercise.sets,
      prescribedWeightKg: heldWeightKg,
      repsMin: 3,
      repsMax: 6,
      targetRirMin: 2,
      targetRirMax: 2,
      progressionBadge: badge,
      progressionTone: nextTone,
      progressionReason: reason,
      mesocycleBadge: badge,
      mesocycleReason: reason,
    };
  }

  if (role === 'backoff') {
    const nextSets = Math.max(1, exercise.sets - 1);
    const pairedTopWeight = exercise.definition.pairedTopExerciseId
      ? adjustedTopWeights.get(exercise.definition.pairedTopExerciseId)
      : undefined;
    const nextWeightKg =
      pairedTopWeight !== undefined && exercise.definition.backoffRatio
        ? calculateBackoffWeight(
            pairedTopWeight,
            exercise.definition.backoffRatio,
          )
        : exercise.prescribedWeightKg;
    const badge = '감량 백오프 절제';
    const reason =
      '감량 중 피로 누적을 줄이기 위해 백오프 세트를 줄이고 RIR 2를 지켜요';
    return {
      ...exercise,
      preMesocycleWeightKg:
        exercise.preMesocycleWeightKg ?? exercise.prescribedWeightKg,
      preMesocycleSets: exercise.preMesocycleSets ?? exercise.sets,
      prescribedWeightKg: nextWeightKg,
      sets: nextSets,
      targetRirMin: 2,
      targetRirMax: 2,
      mesocycleBadge: badge,
      mesocycleReason: reason,
    };
  }

  const nextSets = Math.max(2, exercise.sets - 1);
  const badge = '감량 볼륨 절제';
  const reason =
    '감량 근보존 블록에 맞춰 보조 세트를 8~10세트 밴드로 절제해요';
  return {
    ...exercise,
    sets: nextSets,
    targetRirMin: 2,
    targetRirMax: 3,
    mesocycleBadge: badge,
    mesocycleReason: reason,
  };
}

export interface AppliedMesocycleSessionResult {
  session: PrescribedSession;
  progress: MesocycleProgress;
  applied: boolean;
}

/**
 * Pure prescription overlay for the active mesocycle block.
 * Priority: started/completed session > ai/plan.json > activeCycle > default template.
 * Always apply this BEFORE applyAiSessionOverride so ai/plan.json wins on explicit fields.
 */
export function applyMesocycleToSession(
  prescribed: PrescribedSession,
  activeCycle: ActiveMesocycle,
  referenceDateISO: string = formatLocalIsoDate(),
): AppliedMesocycleSessionResult {
  const progress = getMesocycleProgress(activeCycle, referenceDateISO);

  if (prescribed.exercises.length === 0) {
    return {
      session: {
        ...prescribed,
        appliedMesocycle: {
          phase: progress.phase,
          label: progress.shortLabel,
          currentWeek: progress.currentWeek,
          plannedWeeks: progress.plannedWeeks,
          isDeloadWeek: progress.isDeloadWeek,
        },
      },
      progress,
      applied: false,
    };
  }

  const adjustedTopWeights = new Map<string, number>();
  const nextExercises = prescribed.exercises.map((exercise) =>
    applyPhaseToExercise(
      exercise,
      activeCycle.phase,
      progress.isDeloadWeek,
      adjustedTopWeights,
    ),
  );

  return {
    session: {
      ...prescribed,
      isDeloadWeek: prescribed.isDeloadWeek || progress.isDeloadWeek,
      exercises: nextExercises,
      appliedMesocycle: {
        phase: progress.phase,
        label: progress.shortLabel,
        currentWeek: progress.currentWeek,
        plannedWeeks: progress.plannedWeeks,
        isDeloadWeek: progress.isDeloadWeek,
      },
    },
    progress,
    applied: true,
  };
}
