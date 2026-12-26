import { z } from 'zod';
import { CoachRequestSchema } from '../domain/ai-coach';
import {
  BodyCheckInDataSchema,
  FunctionalCheckDataSchema,
  JointPainAreaSchema,
  JointPainEntrySchema,
  ReadinessDataSchema,
  TrainingGoalProfileSchema,
  calculateBodyMetricsSummary,
} from '../domain/body-metrics';
import { getDefaultWeekFor } from '../domain/day-plan';
import { summarizeDietDay } from '../domain/diet';
import { extractCurrentLiftE1rms } from '../domain/e1rm-engine';
import {
  calculateCnsFatigue,
  getDayKeyFromIsoDate,
} from '../domain/fatigue-engine';
import {
  ActiveMesocycleSchema,
  MesocycleHistoryEntrySchema,
  getMesocycleProgress,
} from '../domain/mesocycle';
import type { CycleWeek } from '../domain/types';
import { getProgram } from '../domain/program';
import {
  CycleWeekSchema,
  DayKeySchema,
  DietCycleConfigSchema,
  DietDayLogSchema,
  F45SessionLogSchema,
  IsoDateSchema,
  LowerBodyImpactSchema,
  OneRmMapSchema,
  PtSessionLogSchema,
  RecoveryCheckLogSchema,
  UserProfileSchema,
  WeekLayoutSchema,
  WeightSessionLogSchema,
  type PersistedAppState,
} from '../store/schemas';

export const AI_PLAN_PATH = 'ai/plan.json';
export const AI_COACH_PATH = 'ai/coach.json';

export function buildDailyLogPath(dateISO: string, deviceId: string): string {
  return `logs/${dateISO}.${deviceId}.json`;
}

export function buildDailyRequestsPath(
  dateISO: string,
  deviceId: string,
): string {
  return `requests/${dateISO}.${deviceId}.json`;
}

export function buildProfileSnapshotPath(deviceId: string): string {
  return `state/profile.${deviceId}.json`;
}

const MacrosSchema = z.object({
  kcal: z.number(),
  proteinG: z.number(),
  fatG: z.number(),
  carbG: z.number(),
});

const DietSyncSummarySchema = z.object({
  planId: z.string(),
  planName: z.string(),
  carbLevel: z.enum(['high', 'medium', 'low']).nullable(),
  doneMealCount: z.number().int().min(0),
  totalMealCount: z.number().int().min(0),
  eaten: MacrosSchema,
  planned: MacrosSchema,
  targets: MacrosSchema,
});

export const DailySyncLogFileSchema = z.object({
  schemaVersion: z.literal(1),
  dateISO: IsoDateSchema,
  dayKey: DayKeySchema,
  deviceId: z.string().min(1),
  updatedAt: z.string().min(1),
  cycleWeek: CycleWeekSchema,
  programId: z.string().min(1),
  weightSessions: z.array(WeightSessionLogSchema),
  f45Session: F45SessionLogSchema.nullable(),
  ptSession: PtSessionLogSchema.nullable(),
  recoveryCheck: RecoveryCheckLogSchema.nullable(),
  diet: z.object({
    log: DietDayLogSchema.nullable(),
    summary: DietSyncSummarySchema.nullable(),
  }),
  conditionSummary: z.object({
    cnsScore: z.number(),
    cnsStatus: z.enum(['optimal', 'caution', 'overload']),
    shouldSuggestBackoffTrim: z.boolean(),
    isDeloadWeek: z.boolean(),
    recoveryCheckedCount: z.number().int().min(0),
    f45Rpe: z.number().nullable(),
    f45LowerBodyImpact: LowerBodyImpactSchema.nullable(),
  }),
  bodyCheckIn: BodyCheckInDataSchema.optional(),
  readiness: ReadinessDataSchema.optional(),
  jointPain: z.array(JointPainEntrySchema).optional(),
  functionalCheck: FunctionalCheckDataSchema.optional(),
});

export const ProfileBodyMetricsSummarySchema = z.object({
  asOfDateISO: IsoDateSchema,
  latestWeightKg: z.number(),
  sevenDayAvgWeightKg: z.number(),
  weeklyWeightChangePct: z.number().nullable(),
  hasWeightTrendData: z.boolean(),
  leanMassKg: z.number(),
  ffmi: z.number().nullable(),
  normalizedFfmi: z.number().nullable(),
  waistCm: z.number().nullable(),
  whtr: z.number().nullable(),
  whtrStatus: z.enum(['optimal', 'caution', 'cut_signal']).nullable(),
  pullToPushRatio: z.number().nullable(),
  restingHrLatestBpm: z.number().nullable(),
  restingHrAvg14dBpm: z.number().nullable(),
  restingHrElevated: z.boolean(),
  jointPain14d: z.object({
    maxScore: z.number().int().min(0).max(10),
    overallSafetyLevel: z.enum(['none', 'mild', 'modify', 'stop']),
    areas: z.array(
      z.object({
        area: JointPainAreaSchema,
        maxScore: z.number().int().min(0).max(10),
        loggedDays: z.number().int().min(1),
        safetyLevel: z.enum(['mild', 'modify', 'stop']),
      }),
    ),
  }),
  functionalCheck: z
    .object({
      dateISO: IsoDateSchema,
      sidePlankLeftSec: z.number().nullable(),
      sidePlankRightSec: z.number().nullable(),
      sidePlankAsymmetryPct: z.number().nullable(),
      conditioningScore: z.number().nullable(),
      conditioningLabel: z.string().nullable(),
      deepSquatPass: z.boolean().nullable(),
      straightLegRaisePass: z.boolean().nullable(),
    })
    .nullable(),
});

export const ProfileSnapshotFileSchema = z.object({
  schemaVersion: z.literal(1),
  deviceId: z.string().min(1),
  updatedAt: z.string().min(1),
  isDemoMode: z.boolean(),
  programId: z.string().min(1),
  currentCycleWeek: CycleWeekSchema,
  userProfile: UserProfileSchema,
  trainingGoal: TrainingGoalProfileSchema,
  latestBodyMetricsSummary: ProfileBodyMetricsSummarySchema,
  currentEstimatedOneRm: OneRmMapSchema,
  defaultWeekLayout: WeekLayoutSchema,
  weekLayoutOverrides: z.record(IsoDateSchema, WeekLayoutSchema),
  dietCycle: DietCycleConfigSchema,
  preferAlternatives: z.record(z.string(), z.boolean()),
  activeAiPlanRevision: z.string().nullable(),
  dismissedAiPlanRevisions: z.array(z.string()),
  activeCycle: ActiveMesocycleSchema.nullable().default(null),
  cycleHistory: z.array(MesocycleHistoryEntrySchema).max(10).default([]),
  dismissedCycleProposalIds: z.array(z.string()).default([]),
});

export const CoachRequestsFileSchema = z.object({
  schemaVersion: z.literal(1),
  dateISO: IsoDateSchema,
  deviceId: z.string().min(1),
  updatedAt: z.string().min(1),
  requests: z.array(CoachRequestSchema),
});

export type DailySyncLogFile = z.infer<typeof DailySyncLogFileSchema>;
export type ProfileSnapshotFile = z.infer<typeof ProfileSnapshotFileSchema>;
export type CoachRequestsFile = z.infer<typeof CoachRequestsFileSchema>;

export function buildDailySyncLogPayload(
  state: PersistedAppState,
  dateISO: string,
  deviceId: string,
  nowIso: string = new Date().toISOString(),
): DailySyncLogFile {
  const dayKey = getDayKeyFromIsoDate(dateISO);
  const weightSessions = state.weightLogs.filter(
    (log) => log.dateISO === dateISO,
  );
  const f45Session =
    state.f45Logs.find((log) => log.dateISO === dateISO) ?? null;
  const ptSession =
    state.ptLogs.find((log) => log.dateISO === dateISO) ?? null;
  const recoveryCheck =
    state.recoveryLogs.find((log) => log.dateISO === dateISO) ?? null;
  const dietLog =
    state.dietLogs.find((log) => log.dateISO === dateISO) ?? null;

  const dietSummary = dietLog
    ? (() => {
        const summarized = summarizeDietDay(dateISO, dietLog, state.dietCycle);
        return {
          planId: summarized.plan.id,
          planName: summarized.plan.name,
          carbLevel: summarized.plan.carbLevel ?? null,
          doneMealCount: summarized.doneMealCount,
          totalMealCount: summarized.plan.meals.length,
          eaten: summarized.eaten,
          planned: summarized.planned,
          targets: summarized.plan.targets,
        };
      })()
    : null;

  const activeCycleProgress = state.activeCycle
    ? getMesocycleProgress(state.activeCycle, dateISO)
    : null;
  const isDeloadWeek = activeCycleProgress
    ? activeCycleProgress.isDeloadWeek
    : state.currentCycleWeek === 6;
  const effectiveCycleWeekForCns: CycleWeek = state.activeCycle
    ? isDeloadWeek
      ? 6
      : state.currentCycleWeek === 6
        ? 1
        : state.currentCycleWeek
    : state.currentCycleWeek;

  const cns = calculateCnsFatigue({
    referenceDateISO: dateISO,
    cycleWeek: effectiveCycleWeekForCns,
    weightLogs: state.weightLogs,
    f45Logs: state.f45Logs,
    recoveryLogs: state.recoveryLogs,
  });

  const bodyCheckInLog = state.bodyCheckInLogs[dateISO];

  return {
    schemaVersion: 1,
    dateISO,
    dayKey,
    deviceId,
    updatedAt: nowIso,
    cycleWeek: effectiveCycleWeekForCns,
    programId: state.programId,
    weightSessions,
    f45Session,
    ptSession,
    recoveryCheck,
    diet: {
      log: dietLog,
      summary: dietSummary,
    },
    conditionSummary: {
      cnsScore: cns.score,
      cnsStatus: cns.status,
      shouldSuggestBackoffTrim: cns.shouldSuggestBackoffTrim,
      isDeloadWeek,
      recoveryCheckedCount: recoveryCheck?.checkedItemIds.length ?? 0,
      f45Rpe: f45Session?.rpe ?? null,
      f45LowerBodyImpact: f45Session?.lowerBodyImpact ?? null,
    },
    ...(bodyCheckInLog?.bodyCheckIn
      ? { bodyCheckIn: { ...bodyCheckInLog.bodyCheckIn } }
      : {}),
    ...(bodyCheckInLog?.readiness
      ? { readiness: { ...bodyCheckInLog.readiness } }
      : {}),
    ...(bodyCheckInLog
      ? {
          jointPain: bodyCheckInLog.jointPain.map((item) => ({
            area: item.area,
            score: item.score,
            ...(item.note ? { note: item.note } : {}),
          })),
        }
      : {}),
    ...(bodyCheckInLog?.functionalCheck
      ? { functionalCheck: { ...bodyCheckInLog.functionalCheck } }
      : {}),
  };
}

function formatLocalIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Builds an explicitly whitelisted profile snapshot for state/profile.<deviceId>.json.
 * Never includes GitHub PAT, sync credentials, or personal API keys.
 */
export function buildProfileSnapshotPayload(
  state: PersistedAppState,
  deviceId: string,
  nowIso: string = new Date().toISOString(),
  referenceDateISO?: string,
): ProfileSnapshotFile {
  const program = getProgram(state.programId);
  const defaultWeekLayout = getDefaultWeekFor(program, {
    customDefaultWeeks: state.customDefaultWeeks,
  });
  const currentEstimatedOneRm = extractCurrentLiftE1rms(
    state.weightLogs,
    state.userProfile.baseOneRm,
  );
  const parsedNow = new Date(nowIso);
  const fallbackLocalDate = Number.isNaN(parsedNow.getTime())
    ? formatLocalIsoDate(new Date())
    : formatLocalIsoDate(parsedNow);
  const resolvedReferenceDateISO =
    referenceDateISO && IsoDateSchema.safeParse(referenceDateISO).success
      ? referenceDateISO
      : fallbackLocalDate;

  const summary = calculateBodyMetricsSummary({
    referenceDateISO: resolvedReferenceDateISO,
    userProfile: state.userProfile,
    trainingGoal: state.trainingGoal,
    bodyCheckInLogs: state.bodyCheckInLogs,
    weightLogs: state.weightLogs,
  });

  return {
    schemaVersion: 1,
    deviceId,
    updatedAt: nowIso,
    isDemoMode: state.isDemoMode,
    programId: state.programId,
    currentCycleWeek: state.currentCycleWeek,
    userProfile: {
      heightCm: state.userProfile.heightCm,
      weightKg: state.userProfile.weightKg,
      bodyFatPct: state.userProfile.bodyFatPct,
      baseOneRm: { ...state.userProfile.baseOneRm },
    },
    trainingGoal: {
      primary: state.trainingGoal.primary,
      focusMuscles: [...state.trainingGoal.focusMuscles],
      sexForBenchmarks: state.trainingGoal.sexForBenchmarks,
      preferredBlockWeeks: state.trainingGoal.preferredBlockWeeks,
    },
    latestBodyMetricsSummary: {
      asOfDateISO: summary.asOfDateISO,
      latestWeightKg: summary.weightTrend.latestWeightKg,
      sevenDayAvgWeightKg: summary.weightTrend.sevenDayAvgKg,
      weeklyWeightChangePct: summary.weightTrend.weeklyChangePct,
      hasWeightTrendData: summary.weightTrend.hasTrendData,
      leanMassKg: summary.bodyComposition.leanMassKg,
      ffmi: summary.bodyComposition.ffmi,
      normalizedFfmi: summary.bodyComposition.normalizedFfmi,
      waistCm: summary.whtr.waistCm,
      whtr: summary.whtr.ratio,
      whtrStatus: summary.whtr.status,
      pullToPushRatio: summary.pushPullBalance.pullToPushRatio,
      restingHrLatestBpm: summary.restingHr.latestBpm,
      restingHrAvg14dBpm: summary.restingHr.avg14dBpm,
      restingHrElevated: summary.restingHr.isElevated,
      jointPain14d: {
        maxScore: summary.jointPain14d.maxScore,
        overallSafetyLevel: summary.jointPain14d.overallSafetyLevel,
        areas: summary.jointPain14d.areas.map((item) => ({
          area: item.area,
          maxScore: item.maxScore,
          loggedDays: item.loggedDays,
          safetyLevel: item.safetyLevel,
        })),
      },
      functionalCheck: summary.functionalCheck.dateISO
        ? {
            dateISO: summary.functionalCheck.dateISO,
            sidePlankLeftSec: summary.functionalCheck.sidePlankLeftSec,
            sidePlankRightSec: summary.functionalCheck.sidePlankRightSec,
            sidePlankAsymmetryPct:
              summary.functionalCheck.sidePlankAsymmetryPct,
            conditioningScore: summary.functionalCheck.conditioningScore,
            conditioningLabel: summary.functionalCheck.conditioningLabel,
            deepSquatPass: summary.functionalCheck.deepSquatPass,
            straightLegRaisePass: summary.functionalCheck.straightLegRaisePass,
          }
        : null,
    },
    currentEstimatedOneRm,
    defaultWeekLayout,
    weekLayoutOverrides: { ...state.weekLayoutOverrides },
    dietCycle: {
      startDateISO: state.dietCycle.startDateISO,
      weekOverride: state.dietCycle.weekOverride,
    },
    preferAlternatives: { ...state.settings.preferAlternatives },
    activeAiPlanRevision: state.aiPlan?.revision ?? null,
    dismissedAiPlanRevisions: [...state.dismissedAiPlanRevisions],
    activeCycle: state.activeCycle ? { ...state.activeCycle } : null,
    cycleHistory: state.cycleHistory.slice(0, 10).map((entry) => ({
      ...entry,
    })),
    dismissedCycleProposalIds: [...state.dismissedCycleProposalIds],
  };
}

/**
 * Builds an explicitly whitelisted daily coach requests snapshot for
 * requests/<YYYY-MM-DD>.<deviceId>.json. Never includes PAT or local secrets.
 */
export function buildDailyCoachRequestsPayload(
  state: PersistedAppState,
  dateISO: string,
  deviceId: string,
  nowIso: string = new Date().toISOString(),
): CoachRequestsFile {
  const requests = state.coachRequests
    .filter((item) => item.dateISO === dateISO)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((item) => ({
      id: item.id,
      createdAt: item.createdAt,
      dateISO: item.dateISO,
      tags: [...item.tags],
      note: item.note,
    }));

  return {
    schemaVersion: 1,
    dateISO,
    deviceId,
    updatedAt: nowIso,
    requests,
  };
}
