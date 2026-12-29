import {
  IsoDateSchema,
  JOINT_PAIN_AREA_ORDER,
  JointPainAreaSchema,
  JointPainEntrySchema,
  type JointPainArea,
  type JointPainEntry,
} from '@liftlog/sync-protocol';
import { z } from 'zod';
import { extractCurrentLiftE1rms } from './e1rm-engine';
import { parseIsoDateToUtcDays } from './fatigue-engine';
import { findExerciseById } from './routine-model-a';
import type {
  LiftKey,
  MuscleGroupId,
  UserProfile,
  WeightSessionLog,
} from './types';

export type TrainingGoalPrimary =
  | 'hypertrophy'
  | 'strength'
  | 'fat_loss'
  | 'hybrid_functional'
  | 'joint_health';

export type BenchmarkSex = 'male' | 'female';

export type PreferredBlockWeeks = 4 | 5 | 6;

export interface TrainingGoalProfile {
  primary: TrainingGoalPrimary;
  focusMuscles: MuscleGroupId[];
  sexForBenchmarks: BenchmarkSex;
  preferredBlockWeeks: PreferredBlockWeeks;
}

export type { JointPainArea, JointPainEntry };

export type JointPainSafetyLevel = 'mild' | 'modify' | 'stop';

export interface BodyCheckInData {
  weightKg?: number;
  waistCm?: number;
  bodyFatPct?: number;
  skeletalMuscleKg?: number;
  restingHrBpm?: number;
  measuredFasted?: boolean;
}

export interface ReadinessData {
  sleepHours?: number;
  energyScore?: 1 | 2 | 3 | 4 | 5;
  sorenessScore?: 1 | 2 | 3 | 4 | 5;
}

export interface FunctionalCheckData {
  sidePlankLeftSec?: number;
  sidePlankRightSec?: number;
  conditioningScore?: number;
  conditioningLabel?: string;
  deepSquatPass?: boolean;
  straightLegRaisePass?: boolean;
}

export interface DailyBodyCheckInLog {
  dateISO: string;
  updatedAt: string;
  bodyCheckIn?: BodyCheckInData;
  readiness?: ReadinessData;
  jointPain: JointPainEntry[];
  functionalCheck?: FunctionalCheckData;
  note?: string;
}

export const TRAINING_GOAL_PRIMARY_ORDER: readonly TrainingGoalPrimary[] = [
  'hypertrophy',
  'strength',
  'fat_loss',
  'hybrid_functional',
  'joint_health',
];

export const TRAINING_GOAL_META: Record<
  TrainingGoalPrimary,
  { label: string; description: string }
> = {
  hypertrophy: {
    label: '근비대',
    description: '근육량과 볼륨을 꾸준히 늘려요',
  },
  strength: {
    label: '스트렝스',
    description: '3대 리프트 최고 중량을 끌어올려요',
  },
  fat_loss: {
    label: '체지방 감량',
    description: '근육을 지키면서 체지방과 허리둘레를 줄여요',
  },
  hybrid_functional: {
    label: '기능성 하이브리드',
    description: '근력과 심폐 컨디셔닝을 함께 키워요',
  },
  joint_health: {
    label: '관절 회복',
    description: '통증 부담을 낮추고 가동성과 안정성을 회복해요',
  },
};

export const BENCHMARK_SEX_LABELS: Record<BenchmarkSex, string> = {
  male: '남성',
  female: '여성',
};

export const PREFERRED_BLOCK_WEEKS_OPTIONS: readonly PreferredBlockWeeks[] = [
  4, 5, 6,
];

export const DEFAULT_TRAINING_GOAL_PROFILE: TrainingGoalProfile = {
  primary: 'hypertrophy',
  focusMuscles: [],
  sexForBenchmarks: 'male',
  preferredBlockWeeks: 4,
};

export { JOINT_PAIN_AREA_ORDER };

export const JOINT_PAIN_AREA_LABELS: Record<JointPainArea, string> = {
  knee: '무릎',
  lower_back: '허리',
  shoulder: '어깨',
  elbow: '팔꿈치',
  hip: '고관절',
  wrist: '손목',
  ankle: '발목',
};

export const JOINT_PAIN_SAFETY_LABELS: Record<JointPainSafetyLevel, string> = {
  mild: '경미',
  modify: '강도 조절',
  stop: '부하 중단 권고',
};

export const BODY_CHECKIN_LIMITS = {
  weightKg: { min: 20, max: 300 },
  waistCm: { min: 40, max: 200 },
  bodyFatPct: { min: 3, max: 60 },
  skeletalMuscleKg: { min: 10, max: 100 },
  restingHrBpm: { min: 30, max: 180 },
  sleepHours: { min: 0, max: 24 },
  sidePlankSec: { min: 0, max: 600 },
  conditioningScore: { min: 0, max: 10000 },
} as const;

const MuscleGroupIdSchema = z.enum([
  'chest',
  'back',
  'quads',
  'posterior_chain',
  'shoulders_arms',
  'functional_core',
]) satisfies z.ZodType<MuscleGroupId>;

const IsoDateCheckSchema = IsoDateSchema;

export const TrainingGoalPrimarySchema = z.enum([
  'hypertrophy',
  'strength',
  'fat_loss',
  'hybrid_functional',
  'joint_health',
]) satisfies z.ZodType<TrainingGoalPrimary>;

export const BenchmarkSexSchema = z.enum([
  'male',
  'female',
]) satisfies z.ZodType<BenchmarkSex>;

export const PreferredBlockWeeksSchema = z.union([
  z.literal(4),
  z.literal(5),
  z.literal(6),
]) satisfies z.ZodType<PreferredBlockWeeks>;

export const TrainingGoalProfileSchema = z.object({
  primary: TrainingGoalPrimarySchema.default('hypertrophy'),
  focusMuscles: z.array(MuscleGroupIdSchema).max(2).default([]),
  sexForBenchmarks: BenchmarkSexSchema.default('male'),
  preferredBlockWeeks: PreferredBlockWeeksSchema.default(4),
}) satisfies z.ZodType<TrainingGoalProfile, z.ZodTypeDef, unknown>;

export { JointPainAreaSchema, JointPainEntrySchema };

export const BodyCheckInDataSchema = z.object({
  weightKg: z
    .number()
    .finite()
    .min(BODY_CHECKIN_LIMITS.weightKg.min)
    .max(BODY_CHECKIN_LIMITS.weightKg.max)
    .optional(),
  waistCm: z
    .number()
    .finite()
    .min(BODY_CHECKIN_LIMITS.waistCm.min)
    .max(BODY_CHECKIN_LIMITS.waistCm.max)
    .optional(),
  bodyFatPct: z
    .number()
    .finite()
    .min(BODY_CHECKIN_LIMITS.bodyFatPct.min)
    .max(BODY_CHECKIN_LIMITS.bodyFatPct.max)
    .optional(),
  skeletalMuscleKg: z
    .number()
    .finite()
    .min(BODY_CHECKIN_LIMITS.skeletalMuscleKg.min)
    .max(BODY_CHECKIN_LIMITS.skeletalMuscleKg.max)
    .optional(),
  restingHrBpm: z
    .number()
    .finite()
    .min(BODY_CHECKIN_LIMITS.restingHrBpm.min)
    .max(BODY_CHECKIN_LIMITS.restingHrBpm.max)
    .optional(),
  measuredFasted: z.boolean().optional(),
}) satisfies z.ZodType<BodyCheckInData>;

const Rating1To5Schema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
]);

export const ReadinessDataSchema = z.object({
  sleepHours: z
    .number()
    .finite()
    .min(BODY_CHECKIN_LIMITS.sleepHours.min)
    .max(BODY_CHECKIN_LIMITS.sleepHours.max)
    .optional(),
  energyScore: Rating1To5Schema.optional(),
  sorenessScore: Rating1To5Schema.optional(),
}) satisfies z.ZodType<ReadinessData>;

export const FunctionalCheckDataSchema = z.object({
  sidePlankLeftSec: z
    .number()
    .finite()
    .min(BODY_CHECKIN_LIMITS.sidePlankSec.min)
    .max(BODY_CHECKIN_LIMITS.sidePlankSec.max)
    .optional(),
  sidePlankRightSec: z
    .number()
    .finite()
    .min(BODY_CHECKIN_LIMITS.sidePlankSec.min)
    .max(BODY_CHECKIN_LIMITS.sidePlankSec.max)
    .optional(),
  conditioningScore: z
    .number()
    .finite()
    .min(BODY_CHECKIN_LIMITS.conditioningScore.min)
    .max(BODY_CHECKIN_LIMITS.conditioningScore.max)
    .optional(),
  conditioningLabel: z.string().max(80).optional(),
  deepSquatPass: z.boolean().optional(),
  straightLegRaisePass: z.boolean().optional(),
}) satisfies z.ZodType<FunctionalCheckData>;

export const DailyBodyCheckInLogSchema = z.object({
  dateISO: IsoDateCheckSchema,
  updatedAt: z.string().min(1),
  bodyCheckIn: BodyCheckInDataSchema.optional(),
  readiness: ReadinessDataSchema.optional(),
  jointPain: z.array(JointPainEntrySchema).default([]),
  functionalCheck: FunctionalCheckDataSchema.optional(),
  note: z.string().max(300).optional(),
}) satisfies z.ZodType<DailyBodyCheckInLog, z.ZodTypeDef, unknown>;

export type WhtrStatus = 'optimal' | 'caution' | 'cut_signal';

export type StrengthTier =
  | 'beginner'
  | 'novice'
  | 'intermediate'
  | 'advanced'
  | 'elite';

export const WHTR_STATUS_LABELS: Record<WhtrStatus, string> = {
  optimal: '적정',
  caution: '주의',
  cut_signal: '감량 신호',
};

export const STRENGTH_TIER_LABELS: Record<StrengthTier, string> = {
  beginner: '입문',
  novice: '초급',
  intermediate: '중급',
  advanced: '상급',
  elite: '엘리트',
};

const LIFT_BENCHMARKS: Record<
  BenchmarkSex,
  Record<LiftKey, { novice: number; intermediate: number; advanced: number; elite: number }>
> = {
  male: {
    bench: { novice: 0.75, intermediate: 1.0, advanced: 1.5, elite: 2.0 },
    squat: { novice: 1.0, intermediate: 1.5, advanced: 2.0, elite: 2.5 },
    deadlift: { novice: 1.25, intermediate: 1.75, advanced: 2.25, elite: 3.0 },
    ohp: { novice: 0.5, intermediate: 0.7, advanced: 1.0, elite: 1.3 },
  },
  female: {
    bench: { novice: 0.5, intermediate: 0.75, advanced: 1.0, elite: 1.4 },
    squat: { novice: 0.75, intermediate: 1.15, advanced: 1.5, elite: 2.0 },
    deadlift: { novice: 0.9, intermediate: 1.35, advanced: 1.75, elite: 2.3 },
    ohp: { novice: 0.35, intermediate: 0.5, advanced: 0.75, elite: 1.0 },
  },
};

const LIFT_DISPLAY_LABELS: Record<LiftKey, string> = {
  squat: '스쿼트',
  deadlift: '데드리프트',
  bench: '벤치프레스',
  ohp: 'OHP',
};

export const RELATIVE_STRENGTH_LIFT_ORDER: readonly LiftKey[] = [
  'squat',
  'deadlift',
  'bench',
  'ohp',
];

export type WeightTrendMethod = 'two_week_avg' | 'fallback_estimate' | 'none';

export interface WeightTrendSummary {
  latestWeightKg: number;
  latestWeightDateISO: string | null;
  sevenDayAvgKg: number;
  effectiveBodyweightKg: number;
  weeklyChangeKg: number | null;
  weeklyChangePct: number | null;
  hasTrendData: boolean;
  trendMethod: WeightTrendMethod;
  recent7dCount: number;
  daysSinceLastCheckIn: number | null;
  lastCheckInDateISO: string | null;
}

export interface BodyCompositionSummary {
  heightCm: number;
  weightKg: number;
  bodyFatPct: number;
  bodyFatDeltaPct: number | null;
  bodyFatSource: 'checkin' | 'profile';
  skeletalMuscleKg: number | null;
  leanMassKg: number;
  ffmi: number | null;
  normalizedFfmi: number | null;
}

export interface WhtrSummary {
  waistCm: number | null;
  ratio: number | null;
  status: WhtrStatus | null;
  statusLabel: string | null;
  dateISO: string | null;
}

export interface RelativeLiftMetric {
  liftKey: LiftKey;
  label: string;
  oneRmKg: number;
  ratio: number;
  tier: StrengthTier;
  tierLabel: string;
}

export interface LiftRatiosSummary {
  benchToSquatPct: number | null;
  deadliftToSquatPct: number | null;
  ohpToBenchPct: number | null;
}

export type PushPullStatus =
  | 'no_data'
  | 'pull_only'
  | 'push_heavy'
  | 'below_target'
  | 'optimal'
  | 'pull_heavy';

export interface PushPullBalanceSummary {
  pullSets: number;
  pushSets: number;
  pullToPushRatio: number | null;
  status: PushPullStatus;
  statusLabel: string;
  targetRangeLabel: string;
}

export interface JointPainAreaSummary {
  area: JointPainArea;
  label: string;
  maxScore: number;
  latestScore: number;
  latestDateISO: string;
  loggedDays: number;
  safetyLevel: JointPainSafetyLevel;
  safetyLabel: string;
}

export interface DynamicJointPainInput {
  dateISO: string;
  area: JointPainArea | null;
  bodyRegion: string;
  label: string;
  score: number;
  recordedAt?: string;
  schemaId?: string;
  fieldKey?: string;
}

export interface CustomJointPainSummary {
  bodyRegion: string;
  label: string;
  maxScore: number;
  latestScore: number;
  latestDateISO: string;
  loggedDays: number;
  safetyLevel: JointPainSafetyLevel;
  safetyLabel: string;
}

export interface JointPain14dSummary {
  windowDays: 14;
  hasRecords: boolean;
  maxScore: number;
  overallSafetyLevel: 'none' | JointPainSafetyLevel;
  guidance: string;
  areas: JointPainAreaSummary[];
  customAreas?: CustomJointPainSummary[];
}

export interface RestingHrSummary {
  latestBpm: number | null;
  latestDateISO: string | null;
  avg14dBpm: number | null;
  baseline14dBpm: number | null;
  deltaFromBaselineBpm: number | null;
  isElevated: boolean;
  sampleCount14d: number;
}

export interface FunctionalCheckSummary {
  dateISO: string | null;
  sidePlankLeftSec: number | null;
  sidePlankRightSec: number | null;
  sidePlankAsymmetryPct: number | null;
  sidePlankAsymmetryFlag: boolean;
  conditioningScore: number | null;
  conditioningLabel: string | null;
  deepSquatPass: boolean | null;
  straightLegRaisePass: boolean | null;
}

export interface BodyMetricsSummary {
  asOfDateISO: string;
  sexForBenchmarks: BenchmarkSex;
  weightTrend: WeightTrendSummary;
  bodyComposition: BodyCompositionSummary;
  whtr: WhtrSummary;
  relativeStrength: Record<LiftKey, RelativeLiftMetric>;
  liftRatios: LiftRatiosSummary;
  pushPullBalance: PushPullBalanceSummary;
  jointPain14d: JointPain14dSummary;
  restingHr: RestingHrSummary;
  functionalCheck: FunctionalCheckSummary;
}

export interface CalculateBodyMetricsSummaryInput {
  referenceDateISO: string;
  userProfile: UserProfile;
  trainingGoal?: TrainingGoalProfile;
  bodyCheckInLogs:
    | Record<string, DailyBodyCheckInLog>
    | readonly DailyBodyCheckInLog[];
  weightLogs: readonly WeightSessionLog[];
  dynamicJointPain?: readonly DynamicJointPainInput[];
}

function round1(value: number): number {
  return Number(value.toFixed(1));
}

function round2(value: number): number {
  return Number(value.toFixed(2));
}

function round3(value: number): number {
  return Number(value.toFixed(3));
}

function isPositiveFinite(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isNonNegativeFinite(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function getJointPainSafetyLevel(score: number): JointPainSafetyLevel {
  const safe = Number.isFinite(score) ? Math.max(0, Math.min(10, Math.round(score))) : 0;
  if (safe >= 6) return 'stop';
  if (safe >= 3) return 'modify';
  return 'mild';
}

export function classifyWhtr(ratio: number): WhtrStatus {
  if (!Number.isFinite(ratio)) return 'optimal';
  if (ratio < 0.5 - 1e-9) return 'optimal';
  if (ratio < 0.52 - 1e-9) return 'caution';
  return 'cut_signal';
}

export function classifyRelativeStrengthTier(
  liftKey: LiftKey,
  ratio: number,
  sex: BenchmarkSex,
): StrengthTier {
  if (!Number.isFinite(ratio) || ratio <= 0) return 'beginner';
  const thresholds = LIFT_BENCHMARKS[sex][liftKey];
  if (ratio >= thresholds.elite - 1e-9) return 'elite';
  if (ratio >= thresholds.advanced - 1e-9) return 'advanced';
  if (ratio >= thresholds.intermediate - 1e-9) return 'intermediate';
  if (ratio >= thresholds.novice - 1e-9) return 'novice';
  return 'beginner';
}

function normalizeCheckInLogs(
  input: Record<string, DailyBodyCheckInLog> | readonly DailyBodyCheckInLog[],
  referenceDays: number,
): Array<{ log: DailyBodyCheckInLog; days: number }> {
  const list = Array.isArray(input) ? input : Object.values(input);
  const valid: Array<{ log: DailyBodyCheckInLog; days: number }> = [];

  for (const log of list) {
    if (!log || typeof log.dateISO !== 'string') continue;
    let days: number;
    try {
      days = parseIsoDateToUtcDays(log.dateISO);
    } catch {
      continue;
    }
    if (days > referenceDays) continue;
    valid.push({ log, days });
  }

  return valid.sort((a, b) => a.days - b.days);
}

function hasAnyFunctionalData(
  fc: FunctionalCheckData | undefined,
): fc is FunctionalCheckData {
  if (!fc) return false;
  return (
    isNonNegativeFinite(fc.sidePlankLeftSec) ||
    isNonNegativeFinite(fc.sidePlankRightSec) ||
    isNonNegativeFinite(fc.conditioningScore) ||
    Boolean(fc.conditioningLabel?.trim()) ||
    typeof fc.deepSquatPass === 'boolean' ||
    typeof fc.straightLegRaisePass === 'boolean'
  );
}

function classifyExercisePushPull(
  exerciseId: string,
  exerciseName: string,
  liftKey?: LiftKey,
  role?: WeightSessionLog['exercises'][number]['role'],
): 'push' | 'pull' | null {
  if (role === 'primer') return null;

  const def = findExerciseById(exerciseId);
  if (def) {
    if (def.role === 'primer') return null;
    if (def.primaryMuscles.includes('back')) return 'pull';
    if (
      def.primaryMuscles.includes('chest') ||
      def.liftKey === 'bench' ||
      def.liftKey === 'ohp'
    ) {
      return 'push';
    }
    return null;
  }

  if (liftKey === 'bench' || liftKey === 'ohp') return 'push';

  const haystack = `${exerciseId} ${exerciseName}`.toLowerCase();
  if (haystack.includes('leg') || haystack.includes('레그')) {
    return null;
  }
  if (
    haystack.includes('row') ||
    haystack.includes('pull') ||
    haystack.includes('chin') ||
    haystack.includes('로우') ||
    haystack.includes('풀업') ||
    haystack.includes('친업') ||
    haystack.includes('랫풀')
  ) {
    return 'pull';
  }
  if (
    haystack.includes('bench') ||
    haystack.includes('press') ||
    haystack.includes('dip') ||
    haystack.includes('벤치') ||
    haystack.includes('프레스') ||
    haystack.includes('딥스')
  ) {
    return 'push';
  }
  return null;
}

export function calculateBodyMetricsSummary(
  input: CalculateBodyMetricsSummaryInput,
): BodyMetricsSummary {
  const {
    referenceDateISO,
    userProfile,
    trainingGoal = DEFAULT_TRAINING_GOAL_PROFILE,
    bodyCheckInLogs,
    weightLogs,
    dynamicJointPain = [],
  } = input;

  const referenceDays = parseIsoDateToUtcDays(referenceDateISO);
  const sex = trainingGoal.sexForBenchmarks;
  const sortedLogs = normalizeCheckInLogs(bodyCheckInLogs, referenceDays);

  const lastAnyCheckIn = sortedLogs[sortedLogs.length - 1] ?? null;
  const lastCheckInDateISO = lastAnyCheckIn ? lastAnyCheckIn.log.dateISO : null;
  const daysSinceLastCheckIn = lastAnyCheckIn
    ? Math.max(0, referenceDays - lastAnyCheckIn.days)
    : null;

  // 1. Weight 7-day moving average & weekly rate of change
  const weightEntries = sortedLogs.filter((entry) =>
    isPositiveFinite(entry.log.bodyCheckIn?.weightKg),
  );
  const latestWeightEntry = weightEntries[weightEntries.length - 1] ?? null;
  const profileWeight = isPositiveFinite(userProfile.weightKg)
    ? userProfile.weightKg
    : 0;

  const latestWeightKg = latestWeightEntry
    ? round2(latestWeightEntry.log.bodyCheckIn!.weightKg!)
    : round2(profileWeight);
  const latestWeightDateISO = latestWeightEntry
    ? latestWeightEntry.log.dateISO
    : null;

  const recent7dWeights = weightEntries.filter(
    (entry) => referenceDays - entry.days >= 0 && referenceDays - entry.days <= 6,
  );
  const prev7dWeights = weightEntries.filter(
    (entry) => referenceDays - entry.days >= 7 && referenceDays - entry.days <= 13,
  );

  const meanWeight = (entries: typeof weightEntries): number => {
    if (entries.length === 0) return 0;
    const sum = entries.reduce(
      (acc, entry) => acc + (entry.log.bodyCheckIn?.weightKg ?? 0),
      0,
    );
    return sum / entries.length;
  };

  let sevenDayAvgRaw: number;
  if (recent7dWeights.length > 0) {
    sevenDayAvgRaw = meanWeight(recent7dWeights);
  } else if (latestWeightEntry) {
    const windowEnd = latestWeightEntry.days;
    const latestWindow = weightEntries.filter(
      (entry) => windowEnd - entry.days >= 0 && windowEnd - entry.days <= 6,
    );
    sevenDayAvgRaw = meanWeight(latestWindow);
  } else {
    sevenDayAvgRaw = profileWeight;
  }

  let weeklyChangeKg: number | null = null;
  let weeklyChangePct: number | null = null;
  let hasTrendData = false;
  let trendMethod: WeightTrendMethod = 'none';

  if (recent7dWeights.length > 0 && prev7dWeights.length > 0) {
    const currAvg = meanWeight(recent7dWeights);
    const prevAvg = meanWeight(prev7dWeights);
    if (prevAvg > 0) {
      const diff = currAvg - prevAvg;
      weeklyChangeKg = round2(diff);
      weeklyChangePct = round2((diff / prevAvg) * 100);
      hasTrendData = true;
      trendMethod = 'two_week_avg';
    }
  } else if (weightEntries.length >= 2) {
    const newest = weightEntries[weightEntries.length - 1]!;
    if (referenceDays - newest.days <= 28) {
      const within28d = weightEntries.filter(
        (entry) => newest.days - entry.days <= 28,
      );
      const oldest = within28d[0];
      if (oldest) {
        const daysDiff = newest.days - oldest.days;
        const olderKg = oldest.log.bodyCheckIn!.weightKg!;
        const newerKg = newest.log.bodyCheckIn!.weightKg!;
        if (daysDiff >= 3 && olderKg > 0) {
          const ratePerWeekKg = ((newerKg - olderKg) / daysDiff) * 7;
          weeklyChangeKg = round2(ratePerWeekKg);
          weeklyChangePct = round2((ratePerWeekKg / olderKg) * 100);
          hasTrendData = true;
          trendMethod = 'fallback_estimate';
        }
      }
    }
  }

  const sevenDayAvgKg = round2(sevenDayAvgRaw);
  const effectiveBodyweightKg =
    recent7dWeights.length > 0 && sevenDayAvgKg > 0
      ? sevenDayAvgKg
      : latestWeightKg > 0
        ? latestWeightKg
        : round2(profileWeight);

  // 2. Lean mass, FFMI, Normalized FFMI
  const heightCm = isPositiveFinite(userProfile.heightCm)
    ? userProfile.heightCm
    : 0;
  const heightM = heightCm / 100;

  const bodyFatEntries = sortedLogs.filter((entry) => {
    const pct = entry.log.bodyCheckIn?.bodyFatPct;
    return typeof pct === 'number' && Number.isFinite(pct) && pct >= 0 && pct <= 100;
  });
  const latestBodyFatEntry = bodyFatEntries[bodyFatEntries.length - 1] ?? null;
  const prevBodyFatEntry =
    bodyFatEntries.length >= 2
      ? bodyFatEntries[bodyFatEntries.length - 2]!
      : null;

  const profileBodyFat =
    Number.isFinite(userProfile.bodyFatPct) &&
    userProfile.bodyFatPct >= 0 &&
    userProfile.bodyFatPct <= 100
      ? userProfile.bodyFatPct
      : 0;
  const bodyFatPct = latestBodyFatEntry
    ? round1(latestBodyFatEntry.log.bodyCheckIn!.bodyFatPct!)
    : round1(profileBodyFat);
  const bodyFatDeltaPct =
    latestBodyFatEntry && prevBodyFatEntry
      ? round1(
          latestBodyFatEntry.log.bodyCheckIn!.bodyFatPct! -
            prevBodyFatEntry.log.bodyCheckIn!.bodyFatPct!,
        )
      : null;

  const skeletalEntries = sortedLogs.filter((entry) =>
    isPositiveFinite(entry.log.bodyCheckIn?.skeletalMuscleKg),
  );
  const latestSkeletalEntry = skeletalEntries[skeletalEntries.length - 1] ?? null;
  const skeletalMuscleKg = latestSkeletalEntry
    ? round2(latestSkeletalEntry.log.bodyCheckIn!.skeletalMuscleKg!)
    : null;

  const leanMassRaw =
    latestWeightKg > 0 ? latestWeightKg * (1 - bodyFatPct / 100) : 0;
  const leanMassKg = round2(Math.max(0, leanMassRaw));

  let ffmi: number | null = null;
  let normalizedFfmi: number | null = null;
  if (heightM > 0 && leanMassRaw > 0) {
    const rawFfmi = leanMassRaw / (heightM * heightM);
    const rawNormalized = rawFfmi + 6.1 * (1.8 - heightM);
    ffmi = round2(rawFfmi);
    normalizedFfmi = round2(rawNormalized);
  }

  // 3. WHtR (Waist-to-Height Ratio)
  const waistEntries = sortedLogs.filter((entry) =>
    isPositiveFinite(entry.log.bodyCheckIn?.waistCm),
  );
  const latestWaistEntry = waistEntries[waistEntries.length - 1] ?? null;

  let whtr: WhtrSummary = {
    waistCm: null,
    ratio: null,
    status: null,
    statusLabel: null,
    dateISO: null,
  };
  if (latestWaistEntry && heightCm > 0) {
    const waistCm = round1(latestWaistEntry.log.bodyCheckIn!.waistCm!);
    const rawRatio = latestWaistEntry.log.bodyCheckIn!.waistCm! / heightCm;
    const displayRatio = round3(rawRatio);
    const status = classifyWhtr(displayRatio);
    whtr = {
      waistCm,
      ratio: displayRatio,
      status,
      statusLabel: WHTR_STATUS_LABELS[status],
      dateISO: latestWaistEntry.log.dateISO,
    };
  }

  // 4. Relative strength & tiers (filter out weight logs after referenceDateISO)
  const eligibleWeightLogs = weightLogs.filter((log) => {
    try {
      return parseIsoDateToUtcDays(log.dateISO) <= referenceDays;
    } catch {
      return false;
    }
  });
  const currentOneRm = extractCurrentLiftE1rms(
    eligibleWeightLogs,
    userProfile.baseOneRm,
  );

  const buildRelativeLift = (liftKey: LiftKey): RelativeLiftMetric => {
    const oneRmKg = isNonNegativeFinite(currentOneRm[liftKey])
      ? round1(currentOneRm[liftKey])
      : 0;
    const ratio =
      effectiveBodyweightKg > 0 && oneRmKg > 0
        ? round2(oneRmKg / effectiveBodyweightKg)
        : 0;
    const tier = classifyRelativeStrengthTier(liftKey, ratio, sex);
    return {
      liftKey,
      label: LIFT_DISPLAY_LABELS[liftKey],
      oneRmKg,
      ratio,
      tier,
      tierLabel: STRENGTH_TIER_LABELS[tier],
    };
  };

  const relativeStrength: Record<LiftKey, RelativeLiftMetric> = {
    bench: buildRelativeLift('bench'),
    squat: buildRelativeLift('squat'),
    deadlift: buildRelativeLift('deadlift'),
    ohp: buildRelativeLift('ohp'),
  };

  // 5. Lift ratios (zero-division protected)
  const liftRatios: LiftRatiosSummary = {
    benchToSquatPct:
      currentOneRm.squat > 0
        ? round1((currentOneRm.bench / currentOneRm.squat) * 100)
        : null,
    deadliftToSquatPct:
      currentOneRm.squat > 0
        ? round1((currentOneRm.deadlift / currentOneRm.squat) * 100)
        : null,
    ohpToBenchPct:
      currentOneRm.bench > 0
        ? round1((currentOneRm.ohp / currentOneRm.bench) * 100)
        : null,
  };

  // 6. Push vs Pull weekly completed sets (last 7 days: 0..6 days ago)
  let pullSets = 0;
  let pushSets = 0;
  for (const log of weightLogs) {
    let logDays: number;
    try {
      logDays = parseIsoDateToUtcDays(log.dateISO);
    } catch {
      continue;
    }
    const deltaDays = referenceDays - logDays;
    if (deltaDays < 0 || deltaDays > 6) continue;

    for (const ex of log.exercises) {
      const completedCount = ex.sets.filter((s) => s.completed).length;
      if (completedCount <= 0) continue;

      const movement = classifyExercisePushPull(
        ex.exerciseId,
        ex.exerciseName,
        ex.liftKey,
        ex.role,
      );
      if (movement === 'pull') {
        pullSets += completedCount;
      } else if (movement === 'push') {
        pushSets += completedCount;
      }
    }
  }

  const pullToPushRatio = pushSets > 0 ? round2(pullSets / pushSets) : null;
  let pushPullStatus: PushPullStatus;
  let pushPullStatusLabel: string;
  if (pullSets === 0 && pushSets === 0) {
    pushPullStatus = 'no_data';
    pushPullStatusLabel = '기록 없음';
  } else if (pushSets === 0 && pullSets > 0) {
    pushPullStatus = 'pull_only';
    pushPullStatusLabel = '당기기만 기록';
  } else if (pullToPushRatio !== null && pullToPushRatio < 1.0) {
    pushPullStatus = 'push_heavy';
    pushPullStatusLabel = '밀기 비중 높음';
  } else if (pullToPushRatio !== null && pullToPushRatio < 1.5) {
    pushPullStatus = 'below_target';
    pushPullStatusLabel = '당기기 보강 권장';
  } else if (pullToPushRatio !== null && pullToPushRatio <= 2.0) {
    pushPullStatus = 'optimal';
    pushPullStatusLabel = '목표 균형';
  } else {
    pushPullStatus = 'pull_heavy';
    pushPullStatusLabel = '당기기 비중 높음';
  }

  const pushPullBalance: PushPullBalanceSummary = {
    pullSets,
    pushSets,
    pullToPushRatio,
    status: pushPullStatus,
    statusLabel: pushPullStatusLabel,
    targetRangeLabel: '목표 1.5~2.0',
  };

  // 7. 14-day joint pain aggregation (0..13 days ago)
  const painByArea = new Map<
    JointPainArea,
    {
      maxScore: number;
      latestScore: number;
      latestDateISO: string;
      dates: Set<string>;
    }
  >();

  for (const { log, days } of sortedLogs) {
    const deltaDays = referenceDays - days;
    if (deltaDays < 0 || deltaDays > 13) continue;

    for (const entry of log.jointPain) {
      const score = Number.isFinite(entry.score)
        ? Math.max(0, Math.min(10, Math.round(entry.score)))
        : 0;
      const existing = painByArea.get(entry.area);
      if (!existing) {
        painByArea.set(entry.area, {
          maxScore: score,
          latestScore: score,
          latestDateISO: log.dateISO,
          dates: new Set([log.dateISO]),
        });
      } else {
        existing.maxScore = Math.max(existing.maxScore, score);
        if (log.dateISO >= existing.latestDateISO) {
          existing.latestScore = score;
          existing.latestDateISO = log.dateISO;
        }
        existing.dates.add(log.dateISO);
      }
    }
  }

  const customPainByRegion = new Map<
    string,
    {
      label: string;
      maxScore: number;
      latestScore: number;
      latestDateISO: string;
      dates: Set<string>;
    }
  >();

  // Deduplicate dynamic joint pain per (dateISO, schemaId, fieldKey/region) keeping the latest recordedAt
  const latestDynamicByDayKey = new Map<string, DynamicJointPainInput>();
  for (const dyn of dynamicJointPain) {
    let dynDays: number;
    try {
      dynDays = parseIsoDateToUtcDays(dyn.dateISO);
    } catch {
      continue;
    }
    const deltaDays = referenceDays - dynDays;
    if (deltaDays < 0 || deltaDays > 13) continue;

    const dedupeKey = `${dyn.dateISO}|${dyn.schemaId ?? ''}|${dyn.fieldKey ?? ''}|${dyn.area ?? dyn.bodyRegion.trim()}`;
    const prev = latestDynamicByDayKey.get(dedupeKey);
    if (!prev) {
      latestDynamicByDayKey.set(dedupeKey, dyn);
      continue;
    }
    const incomingTime = dyn.recordedAt ?? '';
    const prevTime = prev.recordedAt ?? '';
    if (incomingTime >= prevTime) {
      latestDynamicByDayKey.set(dedupeKey, dyn);
    }
  }

  for (const dyn of latestDynamicByDayKey.values()) {
    const score = Number.isFinite(dyn.score)
      ? Math.max(0, Math.min(10, Math.round(dyn.score)))
      : 0;
    if (score <= 0) continue;

    if (dyn.area) {
      const existing = painByArea.get(dyn.area);
      if (!existing) {
        painByArea.set(dyn.area, {
          maxScore: score,
          latestScore: score,
          latestDateISO: dyn.dateISO,
          dates: new Set([dyn.dateISO]),
        });
      } else {
        existing.maxScore = Math.max(existing.maxScore, score);
        if (dyn.dateISO > existing.latestDateISO) {
          existing.latestScore = score;
          existing.latestDateISO = dyn.dateISO;
        } else if (dyn.dateISO === existing.latestDateISO) {
          existing.latestScore = Math.max(existing.latestScore, score);
        }
        existing.dates.add(dyn.dateISO);
      }
    } else {
      const key = dyn.bodyRegion.trim() || dyn.label.trim();
      if (!key) continue;
      const existing = customPainByRegion.get(key);
      if (!existing) {
        customPainByRegion.set(key, {
          label: dyn.label.trim() || key,
          maxScore: score,
          latestScore: score,
          latestDateISO: dyn.dateISO,
          dates: new Set([dyn.dateISO]),
        });
      } else {
        existing.maxScore = Math.max(existing.maxScore, score);
        if (dyn.dateISO > existing.latestDateISO) {
          existing.latestScore = score;
          existing.latestDateISO = dyn.dateISO;
        } else if (dyn.dateISO === existing.latestDateISO) {
          existing.latestScore = Math.max(existing.latestScore, score);
        }
        existing.dates.add(dyn.dateISO);
      }
    }
  }

  const jointPainAreas: JointPainAreaSummary[] = Array.from(
    painByArea.entries(),
  )
    .map(([area, info]) => {
      const safetyLevel = getJointPainSafetyLevel(info.maxScore);
      return {
        area,
        label: JOINT_PAIN_AREA_LABELS[area],
        maxScore: info.maxScore,
        latestScore: info.latestScore,
        latestDateISO: info.latestDateISO,
        loggedDays: info.dates.size,
        safetyLevel,
        safetyLabel: JOINT_PAIN_SAFETY_LABELS[safetyLevel],
      };
    })
    .sort((a, b) => {
      if (b.maxScore !== a.maxScore) return b.maxScore - a.maxScore;
      if (b.loggedDays !== a.loggedDays) return b.loggedDays - a.loggedDays;
      return (
        JOINT_PAIN_AREA_ORDER.indexOf(a.area) -
        JOINT_PAIN_AREA_ORDER.indexOf(b.area)
      );
    });

  const customJointPainAreas: CustomJointPainSummary[] = Array.from(
    customPainByRegion.entries(),
  )
    .map(([bodyRegion, info]) => {
      const safetyLevel = getJointPainSafetyLevel(info.maxScore);
      return {
        bodyRegion,
        label: info.label,
        maxScore: info.maxScore,
        latestScore: info.latestScore,
        latestDateISO: info.latestDateISO,
        loggedDays: info.dates.size,
        safetyLevel,
        safetyLabel: JOINT_PAIN_SAFETY_LABELS[safetyLevel],
      };
    })
    .sort((a, b) => b.maxScore - a.maxScore);

  const hasJointPainRecords =
    jointPainAreas.length > 0 || customJointPainAreas.length > 0;
  const allPainScores = [
    ...jointPainAreas.map((a) => a.maxScore),
    ...customJointPainAreas.map((a) => a.maxScore),
  ];
  const overallMaxPainScore = hasJointPainRecords
    ? Math.max(...allPainScores)
    : 0;
  const overallSafetyLevel: 'none' | JointPainSafetyLevel = hasJointPainRecords
    ? getJointPainSafetyLevel(overallMaxPainScore)
    : 'none';

  const jointPainGuidance =
    overallSafetyLevel === 'stop'
      ? 'NRS 6 이상 부위는 해당 동작 부하를 멈추고 전문 진료를 확인해 주세요'
      : overallSafetyLevel === 'modify'
        ? 'NRS 3~5 부위는 통증이 올라오지 않는 범위로 가동범위와 중량을 조절해 주세요'
        : overallSafetyLevel === 'mild'
          ? '경미한 불편감 수준이에요. 워밍업을 충분히 하고 추이를 살펴봐요'
          : '최근 14일 동안 기록된 관절 통증이 없어요';

  const jointPain14d: JointPain14dSummary = {
    windowDays: 14,
    hasRecords: hasJointPainRecords,
    maxScore: overallMaxPainScore,
    overallSafetyLevel,
    guidance: jointPainGuidance,
    areas: jointPainAreas,
    ...(customJointPainAreas.length > 0
      ? { customAreas: customJointPainAreas }
      : {}),
  };

  // 8. Resting HR (RHR) trend (14-day range)
  const allRhrEntries = sortedLogs.filter((entry) =>
    isPositiveFinite(entry.log.bodyCheckIn?.restingHrBpm),
  );
  const recent14dRhr = allRhrEntries.filter(
    (entry) => referenceDays - entry.days >= 0 && referenceDays - entry.days <= 13,
  );
  const latestRhrEntry = allRhrEntries[allRhrEntries.length - 1] ?? null;

  let restingHr: RestingHrSummary = {
    latestBpm: null,
    latestDateISO: null,
    avg14dBpm: null,
    baseline14dBpm: null,
    deltaFromBaselineBpm: null,
    isElevated: false,
    sampleCount14d: recent14dRhr.length,
  };

  if (latestRhrEntry) {
    const latestBpm = round1(latestRhrEntry.log.bodyCheckIn!.restingHrBpm!);
    const avg14dBpm =
      recent14dRhr.length > 0
        ? round1(
            recent14dRhr.reduce(
              (sum, e) => sum + e.log.bodyCheckIn!.restingHrBpm!,
              0,
            ) / recent14dRhr.length,
          )
        : null;

    const prior14d = recent14dRhr.filter(
      (entry) => entry.log.dateISO !== latestRhrEntry.log.dateISO,
    );
    const baseline14dBpm =
      prior14d.length > 0
        ? round1(
            prior14d.reduce(
              (sum, e) => sum + e.log.bodyCheckIn!.restingHrBpm!,
              0,
            ) / prior14d.length,
          )
        : null;
    const deltaFromBaselineBpm =
      baseline14dBpm !== null ? round1(latestBpm - baseline14dBpm) : null;
    const isElevated =
      deltaFromBaselineBpm !== null && deltaFromBaselineBpm >= 5;

    restingHr = {
      latestBpm,
      latestDateISO: latestRhrEntry.log.dateISO,
      avg14dBpm,
      baseline14dBpm,
      deltaFromBaselineBpm,
      isElevated,
      sampleCount14d: recent14dRhr.length,
    };
  }

  // 9. Latest functional self-check summary
  const functionalEntries = sortedLogs.filter((entry) =>
    hasAnyFunctionalData(entry.log.functionalCheck),
  );
  const latestFunctionalEntry =
    functionalEntries[functionalEntries.length - 1] ?? null;

  let functionalCheck: FunctionalCheckSummary = {
    dateISO: null,
    sidePlankLeftSec: null,
    sidePlankRightSec: null,
    sidePlankAsymmetryPct: null,
    sidePlankAsymmetryFlag: false,
    conditioningScore: null,
    conditioningLabel: null,
    deepSquatPass: null,
    straightLegRaisePass: null,
  };

  if (latestFunctionalEntry?.log.functionalCheck) {
    const fc = latestFunctionalEntry.log.functionalCheck;
    const left = isNonNegativeFinite(fc.sidePlankLeftSec)
      ? Math.round(fc.sidePlankLeftSec)
      : null;
    const right = isNonNegativeFinite(fc.sidePlankRightSec)
      ? Math.round(fc.sidePlankRightSec)
      : null;

    let sidePlankAsymmetryPct: number | null = null;
    if (left !== null && right !== null) {
      const maxSide = Math.max(left, right);
      sidePlankAsymmetryPct =
        maxSide > 0 ? round1((Math.abs(left - right) / maxSide) * 100) : 0;
    }

    functionalCheck = {
      dateISO: latestFunctionalEntry.log.dateISO,
      sidePlankLeftSec: left,
      sidePlankRightSec: right,
      sidePlankAsymmetryPct,
      sidePlankAsymmetryFlag:
        sidePlankAsymmetryPct !== null && sidePlankAsymmetryPct >= 15,
      conditioningScore: isNonNegativeFinite(fc.conditioningScore)
        ? round1(fc.conditioningScore)
        : null,
      conditioningLabel: fc.conditioningLabel?.trim() || null,
      deepSquatPass:
        typeof fc.deepSquatPass === 'boolean' ? fc.deepSquatPass : null,
      straightLegRaisePass:
        typeof fc.straightLegRaisePass === 'boolean'
          ? fc.straightLegRaisePass
          : null,
    };
  }

  return {
    asOfDateISO: referenceDateISO,
    sexForBenchmarks: sex,
    weightTrend: {
      latestWeightKg,
      latestWeightDateISO,
      sevenDayAvgKg,
      effectiveBodyweightKg,
      weeklyChangeKg,
      weeklyChangePct,
      hasTrendData,
      trendMethod,
      recent7dCount: recent7dWeights.length,
      daysSinceLastCheckIn,
      lastCheckInDateISO,
    },
    bodyComposition: {
      heightCm,
      weightKg: latestWeightKg,
      bodyFatPct,
      bodyFatDeltaPct,
      bodyFatSource: latestBodyFatEntry ? 'checkin' : 'profile',
      skeletalMuscleKg,
      leanMassKg,
      ffmi,
      normalizedFfmi,
    },
    whtr,
    relativeStrength,
    liftRatios,
    pushPullBalance,
    jointPain14d,
    restingHr,
    functionalCheck,
  };
}
