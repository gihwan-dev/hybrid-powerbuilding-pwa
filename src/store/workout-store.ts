import {
  A2UISurfaceIdSchema,
  A2UISurfaceSchema,
  ChatMessageSchema,
  ChatSessionSummarySchema,
  CoachMemoryItemSchema,
  DailyMealTimelineSchema,
  DailyWorkoutPlanSchema,
  DietProfileSchema,
  DynamicFormSchemaDefSchema,
  DynamicRecordSchema,
  findPrototypePollutionPaths,
  findSecretIssuesInPayload,
  type A2UISurface,
  type A2UISurfaceId,
  type ChatMessage,
  type ChatSessionSummary,
  type CoachMemoryItem,
  type DailyMealTimeline,
  type DailyWorkoutPlan,
  type DietProfile,
  type DynamicFormSchemaDef,
  type DynamicRecord,
} from '@liftlog/sync-protocol';
import { create } from 'zustand';
import { validateDynamicFormValues } from '../features/a2ui/dynamic-form-validator';
import {
  assertLocalDateIso,
  getLocalTodayIso,
  isLocalDateIso,
  parseLocalDateIso,
  toLocalDateIso,
  type LocalDateISO,
} from '../domain/date-utils';
import type { AiCoachReport, CoachRequest } from '../domain/ai-coach';
import {
  DEFAULT_SYNC_META,
  applyAiSessionOverride,
  findMatchingAiSessionOverride,
  isSessionLockedForAiOverride,
  type AiPlan,
  type SyncMeta,
} from '../domain/ai-plan';
import {
  BODY_CHECKIN_LIMITS,
  DEFAULT_TRAINING_GOAL_PROFILE,
  JointPainAreaSchema,
  PreferredBlockWeeksSchema,
  TrainingGoalPrimarySchema,
  BenchmarkSexSchema,
  type BodyCheckInData,
  type DailyBodyCheckInLog,
  type FunctionalCheckData,
  type JointPainEntry,
  type ReadinessData,
  type TrainingGoalProfile,
} from '../domain/body-metrics';
import { MUSCLE_GROUP_ORDER } from '../domain/volume-engine';
import { buildDemoSeedState } from '../domain/demo-seed';
import {
  calculateE1rm,
  extractCurrentLiftE1rms,
  inferPrimaryLiftKey,
} from '../domain/e1rm-engine';
import { addIsoDays, getDayKeyFromIsoDate } from '../domain/fatigue-engine';
import { clamp, roundToHalf } from '../domain/math';
import {
  CYCLE_PHASE_META,
  CyclePhaseIdSchema,
  applyMesocycleToSession,
  computeCompletedCycleWeeks,
  type ActiveMesocycle,
  type AiCycleProposal,
  type CyclePhaseId,
  type MesocycleHistoryEntry,
} from '../domain/mesocycle';
import {
  applyHighCnsTrim,
  prescribeSession,
  recalculateLiveBackoff,
} from '../domain/progression-engine';
import { DEFAULT_PT_PARTS } from '../domain/day-plan';
import {
  DEFAULT_DIET_CYCLE_CONFIG,
  getMealPlanById,
  getMealPlanForDate,
  resolveLineFood,
  validateCustomMeal,
  type CarbCycleWeek,
  type CustomMealInput,
  type CustomMealValidation,
  type DietCycleConfig,
  type DietDayLog,
} from '../domain/diet';
import {
  DEFAULT_PROGRAM_ID,
  findTemplateById,
  getProgram,
} from '../domain/program';
import type { HiitPlan } from '../domain/hiit-builder';
import {
  DEFAULT_USER_PROFILE,
  findExerciseById,
  scaleInitialWeightForOneRm,
} from '../domain/routine-model-a';
import type {
  CompletedSetLog,
  CycleWeek,
  DayKey,
  F45SessionLog,
  HiitFormat,
  LiftKey,
  LowerBodyImpact,
  OneRmMap,
  PrescribedExercise,
  PtBodyPart,
  PtSessionLog,
  RecoveryCheckLog,
  SlotKind,
  WeekLayout,
  UserProfile,
  WeightExerciseLog,
  WeightSessionLog,
} from '../domain/types';
import {
  AppliedProposalRecordSchema,
  IsoDateSchema,
  PersistedAppStateSchema,
  WeightSessionLogSchema,
  type ActiveExerciseState,
  type ActiveSetDraft,
  type AppliedProposalRecord,
  type ActiveWorkoutSession,
  type AppSettings,
  type LastCompletedSummary,
  type PersistedAppState,
  type RestTimerState,
  type SessionPointer,
} from './schemas';

export const STORAGE_KEY = 'apex400_state_v1';
export const CORRUPTED_BACKUP_KEY = 'apex400_corrupted_backup';

const LIFT_LABELS: Record<LiftKey, string> = {
  bench: '벤치프레스',
  squat: '백 스쿼트',
  deadlift: '데드리프트',
  ohp: 'OHP',
};

const EMPTY_REST_TIMER: RestTimerState = {
  targetEndTimeMs: null,
  totalSeconds: 0,
  nextSetPreview: null,
};

const DEFAULT_SETTINGS: AppSettings = {
  soundEnabled: true,
  vibrationEnabled: true,
  preferAlternatives: {},
};

function cloneDeep<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

const LEGACY_IGNORED_BACKUP_SECRET_PATHS = new Set<string>([
  'backup.settings.geminiApiKey',
]);

export {
  assertLocalDateIso,
  getLocalTodayIso,
  isLocalDateIso,
  parseLocalDateIso,
  toLocalDateIso,
  type LocalDateISO,
};

function cloneDefaultProfile(): UserProfile {
  return {
    ...DEFAULT_USER_PROFILE,
    baseOneRm: { ...DEFAULT_USER_PROFILE.baseOneRm },
  };
}

function cloneSettings(settings?: AppSettings): AppSettings {
  const source = settings ?? DEFAULT_SETTINGS;
  return {
    soundEnabled: source.soundEnabled,
    vibrationEnabled: source.vibrationEnabled,
    preferAlternatives: { ...source.preferAlternatives },
    ...(source.weightUnit !== undefined ? { weightUnit: source.weightUnit } : {}),
    ...(source.autoMacroCalc !== undefined
      ? { autoMacroCalc: source.autoMacroCalc }
      : {}),
    ...(source.autoCoachReplanNotice !== undefined
      ? { autoCoachReplanNotice: source.autoCoachReplanNotice }
      : {}),
  };
}

function cloneSyncMeta(meta?: SyncMeta): SyncMeta {
  const source = meta ?? DEFAULT_SYNC_META;
  return {
    pendingLogDates: [...source.pendingLogDates],
    pendingRequestDates: [...source.pendingRequestDates],
    profileDirty: source.profileDirty,
    lastPushAt: source.lastPushAt,
    lastPullAt: source.lastPullAt,
    lastAiPlanAppliedAt: source.lastAiPlanAppliedAt,
    lastAiPlanStatus: source.lastAiPlanStatus,
    lastAiCoachAppliedAt: source.lastAiCoachAppliedAt,
    lastAiCoachStatus: source.lastAiCoachStatus,
    lastError: source.lastError,
  };
}

function cloneTrainingGoal(goal?: TrainingGoalProfile): TrainingGoalProfile {
  const source = goal ?? DEFAULT_TRAINING_GOAL_PROFILE;
  return {
    primary: source.primary,
    focusMuscles: [...source.focusMuscles],
    sexForBenchmarks: source.sexForBenchmarks,
    preferredBlockWeeks: source.preferredBlockWeeks,
  };
}

function sanitizeOptionalNumber(
  value: number | undefined,
  min: number,
  max: number,
  decimals: number,
  strictlyPositive = false,
): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  if (strictlyPositive && value <= 0) return undefined;
  if (value < min || value > max) return undefined;
  return Number(value.toFixed(decimals));
}

function sanitizeRating1To5(
  value: number | undefined,
): 1 | 2 | 3 | 4 | 5 | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const rounded = Math.round(value);
  if (rounded < 1 || rounded > 5) return undefined;
  return rounded as 1 | 2 | 3 | 4 | 5;
}

function sanitizeBodyCheckInData(
  input: BodyCheckInData | undefined,
): BodyCheckInData | undefined {
  if (!input) return undefined;
  const weightKg = sanitizeOptionalNumber(
    input.weightKg,
    BODY_CHECKIN_LIMITS.weightKg.min,
    BODY_CHECKIN_LIMITS.weightKg.max,
    1,
    false,
  );
  const waistCm = sanitizeOptionalNumber(
    input.waistCm,
    BODY_CHECKIN_LIMITS.waistCm.min,
    BODY_CHECKIN_LIMITS.waistCm.max,
    1,
    false,
  );
  const bodyFatPct = sanitizeOptionalNumber(
    input.bodyFatPct,
    BODY_CHECKIN_LIMITS.bodyFatPct.min,
    BODY_CHECKIN_LIMITS.bodyFatPct.max,
    1,
    false,
  );
  const skeletalMuscleKg = sanitizeOptionalNumber(
    input.skeletalMuscleKg,
    BODY_CHECKIN_LIMITS.skeletalMuscleKg.min,
    BODY_CHECKIN_LIMITS.skeletalMuscleKg.max,
    1,
    false,
  );
  const restingHrBpm = sanitizeOptionalNumber(
    input.restingHrBpm,
    BODY_CHECKIN_LIMITS.restingHrBpm.min,
    BODY_CHECKIN_LIMITS.restingHrBpm.max,
    0,
    false,
  );
  const measuredFasted =
    typeof input.measuredFasted === 'boolean'
      ? input.measuredFasted
      : undefined;

  const result: BodyCheckInData = {
    ...(weightKg !== undefined ? { weightKg } : {}),
    ...(waistCm !== undefined ? { waistCm } : {}),
    ...(bodyFatPct !== undefined ? { bodyFatPct } : {}),
    ...(skeletalMuscleKg !== undefined ? { skeletalMuscleKg } : {}),
    ...(restingHrBpm !== undefined ? { restingHrBpm } : {}),
    ...(measuredFasted !== undefined ? { measuredFasted } : {}),
  };

  return Object.keys(result).length > 0 ? result : undefined;
}

function sanitizeReadinessData(
  input: ReadinessData | undefined,
): ReadinessData | undefined {
  if (!input) return undefined;
  const sleepHours = sanitizeOptionalNumber(
    input.sleepHours,
    BODY_CHECKIN_LIMITS.sleepHours.min,
    BODY_CHECKIN_LIMITS.sleepHours.max,
    1,
    false,
  );
  const energyScore = sanitizeRating1To5(input.energyScore);
  const sorenessScore = sanitizeRating1To5(input.sorenessScore);

  const result: ReadinessData = {
    ...(sleepHours !== undefined ? { sleepHours } : {}),
    ...(energyScore !== undefined ? { energyScore } : {}),
    ...(sorenessScore !== undefined ? { sorenessScore } : {}),
  };

  return Object.keys(result).length > 0 ? result : undefined;
}

function sanitizeJointPainList(
  entries: readonly JointPainEntry[] | undefined,
): JointPainEntry[] {
  if (!entries || entries.length === 0) return [];
  const byArea = new Map<JointPainEntry['area'], JointPainEntry>();
  for (const item of entries) {
    const parsedArea = JointPainAreaSchema.safeParse(item.area);
    if (!parsedArea.success) continue;
    if (typeof item.score !== 'number' || !Number.isFinite(item.score)) continue;
    const score = clamp(Math.round(item.score), 0, 10);
    const trimmedNote = item.note?.trim().slice(0, 200);
    byArea.set(parsedArea.data, {
      area: parsedArea.data,
      score,
      ...(trimmedNote ? { note: trimmedNote } : {}),
    });
  }
  return Array.from(byArea.values());
}

function sanitizeFunctionalCheckData(
  input: FunctionalCheckData | undefined,
): FunctionalCheckData | undefined {
  if (!input) return undefined;
  const sidePlankLeftSec = sanitizeOptionalNumber(
    input.sidePlankLeftSec,
    BODY_CHECKIN_LIMITS.sidePlankSec.min,
    BODY_CHECKIN_LIMITS.sidePlankSec.max,
    0,
    false,
  );
  const sidePlankRightSec = sanitizeOptionalNumber(
    input.sidePlankRightSec,
    BODY_CHECKIN_LIMITS.sidePlankSec.min,
    BODY_CHECKIN_LIMITS.sidePlankSec.max,
    0,
    false,
  );
  const conditioningScore = sanitizeOptionalNumber(
    input.conditioningScore,
    BODY_CHECKIN_LIMITS.conditioningScore.min,
    BODY_CHECKIN_LIMITS.conditioningScore.max,
    1,
    false,
  );
  const conditioningLabel = input.conditioningLabel?.trim().slice(0, 80);
  const deepSquatPass =
    typeof input.deepSquatPass === 'boolean' ? input.deepSquatPass : undefined;
  const straightLegRaisePass =
    typeof input.straightLegRaisePass === 'boolean'
      ? input.straightLegRaisePass
      : undefined;

  const result: FunctionalCheckData = {
    ...(sidePlankLeftSec !== undefined ? { sidePlankLeftSec } : {}),
    ...(sidePlankRightSec !== undefined ? { sidePlankRightSec } : {}),
    ...(conditioningScore !== undefined ? { conditioningScore } : {}),
    ...(conditioningLabel ? { conditioningLabel } : {}),
    ...(deepSquatPass !== undefined ? { deepSquatPass } : {}),
    ...(straightLegRaisePass !== undefined ? { straightLegRaisePass } : {}),
  };

  return Object.keys(result).length > 0 ? result : undefined;
}

function findLatestBodyMetricField(
  logs: Record<string, DailyBodyCheckInLog>,
  getter: (log: DailyBodyCheckInLog) => number | undefined,
): { dateISO: string; value: number } | null {
  let latest: { dateISO: string; value: number } | null = null;
  for (const log of Object.values(logs)) {
    const val = getter(log);
    if (val === undefined) continue;
    if (!latest || log.dateISO > latest.dateISO) {
      latest = { dateISO: log.dateISO, value: val };
    }
  }
  return latest;
}

function markLogDatePending(
  meta: SyncMeta,
  dateISO: string,
  alsoProfileDirty: boolean = false,
): SyncMeta {
  const hasDate = meta.pendingLogDates.includes(dateISO);
  const pendingLogDates = hasDate
    ? meta.pendingLogDates
    : [...meta.pendingLogDates, dateISO].sort();
  return {
    ...meta,
    pendingLogDates,
    profileDirty: meta.profileDirty || alsoProfileDirty,
  };
}

function markRequestDatePending(meta: SyncMeta, dateISO: string): SyncMeta {
  const hasDate = meta.pendingRequestDates.includes(dateISO);
  if (hasDate) return meta;
  return {
    ...meta,
    pendingRequestDates: [...meta.pendingRequestDates, dateISO].sort(),
  };
}

function markProfileDirty(meta: SyncMeta): SyncMeta {
  if (meta.profileDirty) return meta;
  return {
    ...meta,
    profileDirty: true,
  };
}

function buildDefaultDemoPersistedState(
  todayISO: string,
  settings?: AppSettings,
): PersistedAppState {
  const seeded = buildDemoSeedState(todayISO);
  return {
    schemaVersion: 1,
    isDemoMode: true,
    currentCycleWeek: seeded.currentCycleWeek,
    selectedDayOverride: null,
    pendingCnsTrimForDay: null,
    userProfile: seeded.userProfile,
    weightLogs: seeded.weightLogs,
    f45Logs: seeded.f45Logs,
    recoveryLogs: seeded.recoveryLogs,
    activeSession: null,
    lastCompletedSummary: null,
    settings: cloneSettings(settings),
    programId: DEFAULT_PROGRAM_ID,
    customDefaultWeeks: {},
    weekLayoutOverrides: {},
    liftChoices: {},
    ptLogs: [],
    dietLogs: [],
    dietCycle: { ...DEFAULT_DIET_CYCLE_CONFIG },
    hiitPlans: {},
    aiPlan: null,
    aiCoachReport: null,
    coachRequests: [],
    dismissedAiPlanRevisions: [],
    syncMeta: cloneSyncMeta(),
    trainingGoal: cloneTrainingGoal(),
    bodyCheckInLogs: {},
    activeCycle: null,
    cycleHistory: [],
    dismissedCycleProposalIds: [],
    chatMessages: [],
    coachMemories: [],
    chatSessionSummary: null,
    dailyWorkoutPlans: {},
    dailyMealTimelines: {},
    dietProfile: null,
    a2uiSurfaces: {},
    a2uiSurfaceHistory: {},
    hiddenA2uiSurfaceIds: [],
    dynamicFormSchemas: {},
    dynamicRecords: [],
    appliedProposals: {},
  };
}

function buildCleanPersistedState(settings?: AppSettings): PersistedAppState {
  return {
    schemaVersion: 1,
    isDemoMode: false,
    currentCycleWeek: 1,
    selectedDayOverride: null,
    pendingCnsTrimForDay: null,
    userProfile: cloneDefaultProfile(),
    weightLogs: [],
    f45Logs: [],
    recoveryLogs: [],
    activeSession: null,
    lastCompletedSummary: null,
    settings: cloneSettings(settings),
    programId: DEFAULT_PROGRAM_ID,
    customDefaultWeeks: {},
    weekLayoutOverrides: {},
    liftChoices: {},
    ptLogs: [],
    dietLogs: [],
    dietCycle: { ...DEFAULT_DIET_CYCLE_CONFIG },
    hiitPlans: {},
    aiPlan: null,
    aiCoachReport: null,
    coachRequests: [],
    dismissedAiPlanRevisions: [],
    syncMeta: cloneSyncMeta(),
    trainingGoal: cloneTrainingGoal(),
    bodyCheckInLogs: {},
    activeCycle: null,
    cycleHistory: [],
    dismissedCycleProposalIds: [],
    chatMessages: [],
    coachMemories: [],
    chatSessionSummary: null,
    dailyWorkoutPlans: {},
    dailyMealTimelines: {},
    dietProfile: null,
    a2uiSurfaces: {},
    a2uiSurfaceHistory: {},
    hiddenA2uiSurfaceIds: [],
    dynamicFormSchemas: {},
    dynamicRecords: [],
    appliedProposals: {},
  };
}

function resolveDefaultStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function safeWriteStorage(
  storage: Storage | null,
  key: string,
  value: string,
): void {
  if (!storage) return;
  try {
    storage.setItem(key, value);
  } catch {
    // Ignore storage quota or private browsing write failures
  }
}

function extractPersistedState(state: PersistedAppState): PersistedAppState {
  return {
    schemaVersion: 1,
    isDemoMode: state.isDemoMode,
    currentCycleWeek: state.currentCycleWeek,
    selectedDayOverride: state.selectedDayOverride,
    pendingCnsTrimForDay: state.pendingCnsTrimForDay,
    userProfile: state.userProfile,
    weightLogs: state.weightLogs,
    f45Logs: state.f45Logs,
    recoveryLogs: state.recoveryLogs,
    activeSession: state.activeSession,
    lastCompletedSummary: state.lastCompletedSummary,
    settings: state.settings,
    programId: state.programId,
    customDefaultWeeks: state.customDefaultWeeks,
    weekLayoutOverrides: state.weekLayoutOverrides,
    liftChoices: state.liftChoices,
    ptLogs: state.ptLogs,
    dietLogs: state.dietLogs,
    dietCycle: state.dietCycle,
    hiitPlans: state.hiitPlans,
    aiPlan: state.aiPlan,
    aiCoachReport: state.aiCoachReport,
    coachRequests: state.coachRequests,
    dismissedAiPlanRevisions: state.dismissedAiPlanRevisions,
    syncMeta: state.syncMeta,
    trainingGoal: state.trainingGoal,
    bodyCheckInLogs: state.bodyCheckInLogs,
    activeCycle: state.activeCycle,
    cycleHistory: state.cycleHistory,
    dismissedCycleProposalIds: state.dismissedCycleProposalIds,
    chatMessages: state.chatMessages,
    coachMemories: state.coachMemories,
    chatSessionSummary: state.chatSessionSummary,
    dailyWorkoutPlans: state.dailyWorkoutPlans,
    dailyMealTimelines: state.dailyMealTimelines,
    dietProfile: state.dietProfile,
    a2uiSurfaces: state.a2uiSurfaces,
    a2uiSurfaceHistory: state.a2uiSurfaceHistory,
    hiddenA2uiSurfaceIds: state.hiddenA2uiSurfaceIds,
    dynamicFormSchemas: state.dynamicFormSchemas,
    dynamicRecords: state.dynamicRecords,
    appliedProposals: state.appliedProposals,
  };
}

function persistState(storage: Storage | null, state: PersistedAppState): void {
  const payload = extractPersistedState(state);
  safeWriteStorage(storage, STORAGE_KEY, JSON.stringify(payload));
}

function loadInitialPersistedState(
  storage: Storage | null,
  todayISO: string,
): PersistedAppState {
  if (!storage) {
    return buildDefaultDemoPersistedState(todayISO);
  }

  let raw: string | null = null;
  try {
    raw = storage.getItem(STORAGE_KEY);
  } catch {
    return buildDefaultDemoPersistedState(todayISO);
  }

  if (raw === null) {
    const seeded = buildDefaultDemoPersistedState(todayISO);
    persistState(storage, seeded);
    return seeded;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    const validated = PersistedAppStateSchema.safeParse(parsed);
    if (validated.success) {
      return validated.data;
    }
  } catch {
    // Corrupted JSON falls through to backup + fallback
  }

  safeWriteStorage(storage, CORRUPTED_BACKUP_KEY, raw);
  const fallback = buildDefaultDemoPersistedState(todayISO);
  persistState(storage, fallback);
  return fallback;
}

function getDietDraft(
  dietLogs: DietDayLog[],
  dateISO: string,
  dietCycle: DietCycleConfig,
): DietDayLog | null {
  const validDate = IsoDateSchema.safeParse(dateISO);
  if (!validDate.success) return null;
  const existing = dietLogs.find((log) => log.dateISO === validDate.data);
  if (existing && getMealPlanById(existing.planId)) return existing;
  return {
    dateISO: validDate.data,
    planId: getMealPlanForDate(validDate.data, dietCycle).id,
    meals: {},
  };
}

function rebindTodayDietLog(
  dietLogs: DietDayLog[],
  todayISO: string,
  nextDietCycle: DietCycleConfig,
): DietDayLog[] {
  const nextPlan = getMealPlanForDate(todayISO, nextDietCycle);
  return dietLogs.map((log) => {
    if (log.dateISO !== todayISO || log.planId === nextPlan.id) return log;
    const nextMeals: DietDayLog['meals'] = {};
    for (const meal of nextPlan.meals) {
      const prev = log.meals[meal.id];
      if (!prev) continue;
      const validPicks: Record<string, string> = {};
      for (const line of meal.lines) {
        const picked = prev.picks[line.id];
        if (!picked) continue;
        const resolved = resolveLineFood(line, { [line.id]: picked });
        if (resolved.id === picked && picked !== line.defaultFoodId) {
          validPicks[line.id] = picked;
        }
      }
      nextMeals[meal.id] = {
        done: prev.done,
        picks: validPicks,
        ...(prev.custom ? { custom: prev.custom } : {}),
      };
    }
    return {
      ...log,
      planId: nextPlan.id,
      meals: nextMeals,
    };
  });
}

function upsertDietLog(dietLogs: DietDayLog[], next: DietDayLog): DietDayLog[] {
  const exists = dietLogs.some((log) => log.dateISO === next.dateISO);
  return exists
    ? dietLogs.map((log) => (log.dateISO === next.dateISO ? next : log))
    : [...dietLogs, next];
}

function createSessionId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
  return `${prefix}_${Date.now()}_${rand}`;
}

function closeActiveCycleToHistory(
  activeCycle: ActiveMesocycle,
  endDateISO: string,
  summaryNote?: string,
): MesocycleHistoryEntry {
  const completedWeeks = computeCompletedCycleWeeks(
    activeCycle.startDateISO,
    endDateISO,
  );
  const trimmedNote = summaryNote?.trim();
  return {
    id: activeCycle.id,
    phase: activeCycle.phase,
    startDateISO: activeCycle.startDateISO,
    endDateISO,
    plannedWeeks: activeCycle.plannedWeeks,
    completedWeeks,
    ...(activeCycle.proposalId ? { proposalId: activeCycle.proposalId } : {}),
    ...(trimmedNote ? { summaryNote: trimmedNote } : {}),
  };
}

function buildActiveExerciseFromPrescribed(
  ex: PrescribedExercise,
): ActiveExerciseState {
  const def = ex.definition;
  const defaultReps =
    def.role === 'top'
      ? ex.repsMin
      : Math.round((ex.repsMin + ex.repsMax) / 2);
  const defaultDistance =
    ex.activeUnit === 'kg_meters' ? (def.distanceMeters ?? 25) : undefined;

  const sets: ActiveSetDraft[] = Array.from(
    { length: ex.sets },
    (_, index) => ({
      setNumber: index + 1,
      weightKg: ex.prescribedWeightKg,
      reps: defaultReps,
      ...(defaultDistance !== undefined ? { distanceMeters: defaultDistance } : {}),
      rir: null,
      completed: false,
      skipped: false,
    }),
  );

  return {
    exerciseId: def.id,
    activeName: ex.activeName,
    usedAlternative: ex.usedAlternative,
    role: def.role,
    ...(def.liftKey !== undefined ? { liftKey: def.liftKey } : {}),
    ...(def.pairedTopExerciseId !== undefined
      ? { pairedTopExerciseId: def.pairedTopExerciseId }
      : {}),
    ...(def.backoffRatio !== undefined
      ? { backoffRatio: def.backoffRatio }
      : {}),
    activeEquipment: ex.activeEquipment,
    activeUnit: ex.activeUnit,
    repsMin: ex.repsMin,
    repsMax: ex.repsMax,
    targetRirMin: ex.targetRirMin,
    targetRirMax: ex.targetRirMax,
    skipRir: ex.skipRir,
    restSeconds: def.restSeconds,
    progressionBadge: ex.progressionBadge,
    progressionReason: ex.progressionReason,
    lastSessionSummary: ex.lastSessionSummary,
    sets,
  };
}

function isSetOpen(set: ActiveSetDraft | undefined): boolean {
  return Boolean(set && !set.completed && !set.skipped);
}

function findNextIncompletePointer(
  exercises: ActiveExerciseState[],
  afterPointer: SessionPointer,
): SessionPointer | null {
  for (let exIdx = afterPointer.exerciseIndex; exIdx < exercises.length; exIdx += 1) {
    const ex = exercises[exIdx];
    if (!ex) continue;
    const startSetIdx =
      exIdx === afterPointer.exerciseIndex ? afterPointer.setIndex + 1 : 0;
    for (let setIdx = startSetIdx; setIdx < ex.sets.length; setIdx += 1) {
      if (isSetOpen(ex.sets[setIdx])) {
        return { exerciseIndex: exIdx, setIndex: setIdx };
      }
    }
  }

  for (let exIdx = 0; exIdx <= afterPointer.exerciseIndex; exIdx += 1) {
    const ex = exercises[exIdx];
    if (!ex) continue;
    const maxSetIdx =
      exIdx === afterPointer.exerciseIndex
        ? afterPointer.setIndex
        : ex.sets.length;
    for (let setIdx = 0; setIdx < maxSetIdx; setIdx += 1) {
      if (isSetOpen(ex.sets[setIdx])) {
        return { exerciseIndex: exIdx, setIndex: setIdx };
      }
    }
  }

  return null;
}

function formatNextSetPreview(
  exercise: ActiveExerciseState,
  setIndex: number,
): string {
  const nextSet = exercise.sets[setIndex];
  if (!nextSet) {
    return `다음 세트: ${exercise.activeName} ${setIndex + 1}세트`;
  }

  let detail = '';
  if (exercise.activeUnit === 'kg_meters') {
    detail = `${nextSet.weightKg}kg × ${nextSet.distanceMeters ?? 25}m`;
  } else if (exercise.activeUnit === 'kg_added') {
    const weightLabel = nextSet.weightKg > 0 ? `+${nextSet.weightKg}kg` : '맨몸';
    detail = `${weightLabel} × ${nextSet.reps}회`;
  } else {
    detail = `${nextSet.weightKg}kg × ${nextSet.reps}회`;
  }

  return `다음 세트: ${exercise.activeName} ${setIndex + 1}세트 (${detail})`;
}

function extractHistoricalMaxLiftE1rms(
  weightLogs: WeightSessionLog[],
  baseOneRm: OneRmMap,
): OneRmMap {
  const maxByLift: OneRmMap = { ...baseOneRm };
  for (const log of weightLogs) {
    for (const ex of log.exercises) {
      if (!ex.liftKey || ex.role === 'primer') continue;
      for (const s of ex.sets) {
        if (!s.completed || s.weightKg <= 0 || s.actualReps <= 0) continue;
        const e1rm =
          typeof s.e1rmKg === 'number' && s.e1rmKg > 0
            ? roundToHalf(s.e1rmKg)
            : calculateE1rm(s.weightKg, s.actualReps, s.rir ?? 0);
        if (e1rm > maxByLift[ex.liftKey]) {
          maxByLift[ex.liftKey] = e1rm;
        }
      }
    }
  }
  return maxByLift;
}

function recalculateSiblingBackoffs(
  exercises: ActiveExerciseState[],
  topExerciseId: string,
  topWeightKg: number,
  topRir: number | null,
  baseOneRm: OneRmMap,
): ActiveExerciseState[] {
  return exercises.map((ex) => {
    if (ex.pairedTopExerciseId !== topExerciseId) {
      return ex;
    }
    const def = findExerciseById(ex.exerciseId);
    const ratio = ex.backoffRatio ?? def?.backoffRatio;
    if (!ratio || ratio <= 0) {
      return ex;
    }

    const defaultWeightKg = def
      ? scaleInitialWeightForOneRm(def, baseOneRm)
      : (ex.sets[0]?.weightKg ?? 0);

    const recalc = recalculateLiveBackoff({
      topWeightKg,
      ratio,
      actualTopRir: topRir,
      defaultWeightKg,
    });

    return {
      ...ex,
      progressionBadge: recalc.badge,
      progressionReason: recalc.reason,
      sets: ex.sets.map((set) =>
        !set.completed && !set.skipped
          ? { ...set, weightKg: recalc.prescribedWeightKg }
          : set,
      ),
    };
  });
}

function refreshRestPreview(
  restTimer: RestTimerState,
  exercises: ActiveExerciseState[],
  pointer: SessionPointer,
): RestTimerState {
  if (restTimer.targetEndTimeMs === null) {
    return restTimer;
  }
  const nextEx = exercises[pointer.exerciseIndex];
  return {
    ...restTimer,
    nextSetPreview: nextEx
      ? formatNextSetPreview(nextEx, pointer.setIndex)
      : restTimer.nextSetPreview,
  };
}

function buildFinalizedSessionPatch(
  state: PersistedAppState,
  activeSession: ActiveWorkoutSession,
): Partial<PersistedAppState> & { isWorkoutOverlayOpen: boolean } {
  const weightExercises: WeightExerciseLog[] = [];
  let completedSetCount = 0;
  let totalTonnage = 0;

  for (const ex of activeSession.exercises) {
    const completedSets: CompletedSetLog[] = [];
    for (const set of ex.sets) {
      if (!set.completed || set.skipped) continue;
      completedSetCount += 1;
      if (ex.activeUnit !== 'kg_meters') {
        const weightMultiplier = ex.activeUnit === 'kg_per_hand' ? 2 : 1;
        totalTonnage += set.weightKg * weightMultiplier * set.reps;
      }

      completedSets.push({
        setNumber: set.setNumber,
        weightKg: set.weightKg,
        actualReps: set.reps,
        ...(set.distanceMeters !== undefined
          ? { distanceMeters: set.distanceMeters }
          : {}),
        rir: set.rir,
        completed: true,
        ...(set.e1rmKg !== undefined ? { e1rmKg: set.e1rmKg } : {}),
      });
    }

    if (completedSets.length > 0) {
      const def = findExerciseById(ex.exerciseId);
      weightExercises.push({
        exerciseId: ex.exerciseId,
        exerciseName: def?.name ?? ex.activeName,
        role: ex.role,
        ...(ex.liftKey !== undefined ? { liftKey: ex.liftKey } : {}),
        usedAlternative: ex.usedAlternative,
        ...(ex.usedAlternative ? { alternativeName: ex.activeName } : {}),
        sets: completedSets,
      });
    }
  }

  if (completedSetCount === 0) {
    return {
      activeSession: null,
      isWorkoutOverlayOpen: false,
    };
  }

  const durationMinutes = Math.max(
    1,
    Math.round((Date.now() - activeSession.startedAtMs) / 60_000),
  );

  const sessionLog: WeightSessionLog = {
    id: activeSession.id,
    dateISO: activeSession.dateISO,
    dayKey: activeSession.dayKey,
    ...(activeSession.templateId !== undefined
      ? { templateId: activeSession.templateId }
      : {}),
    cycleWeek: activeSession.cycleWeek,
    title: activeSession.title,
    durationMinutes,
    exercises: weightExercises,
  };

  const historicalPeakOneRm = extractHistoricalMaxLiftE1rms(
    state.weightLogs,
    state.userProfile.baseOneRm,
  );
  const sessionPeakOneRm = extractHistoricalMaxLiftE1rms(
    [sessionLog],
    { bench: 0, squat: 0, deadlift: 0, ohp: 0 },
  );
  const nextWeightLogs = [...state.weightLogs, sessionLog];
  const updatedOneRm = extractCurrentLiftE1rms(
    nextWeightLogs,
    state.userProfile.baseOneRm,
  );

  const newPrLabels: string[] = [];
  (['bench', 'squat', 'deadlift', 'ohp'] as const).forEach((lift) => {
    if (sessionPeakOneRm[lift] > historicalPeakOneRm[lift]) {
      newPrLabels.push(`${LIFT_LABELS[lift]} e1RM ${sessionPeakOneRm[lift]}kg`);
    }
  });

  const sbdTotalKg = roundToHalf(
    updatedOneRm.bench + updatedOneRm.squat + updatedOneRm.deadlift,
  );

  const summary: LastCompletedSummary = {
    sessionId: sessionLog.id,
    dateISO: sessionLog.dateISO,
    dayKey: sessionLog.dayKey,
    title: sessionLog.title,
    tonnageKg: Math.round(totalTonnage),
    completedSetCount,
    durationMinutes,
    newPrLabels,
    updatedOneRm,
    sbdTotalKg,
  };

  return {
    weightLogs: nextWeightLogs,
    activeSession: null,
    pendingCnsTrimForDay: null,
    lastCompletedSummary: summary,
    syncMeta: markLogDatePending(state.syncMeta, sessionLog.dateISO, true),
    isWorkoutOverlayOpen: false,
  };
}

function commitSetWithRir(
  state: WorkoutStoreState,
  pointer: SessionPointer,
  rir: number | null,
): Partial<WorkoutStoreState> {
  const session = state.activeSession;
  if (!session) return {};

  const targetExercise = session.exercises[pointer.exerciseIndex];
  const targetSet = targetExercise?.sets[pointer.setIndex];
  if (!targetExercise || !targetSet || targetSet.completed || targetSet.skipped) {
    return {};
  }

  const safeRir =
    targetExercise.skipRir || rir === null
      ? null
      : Number.isFinite(rir)
        ? clamp(Number(rir.toFixed(1)), 0, 10)
        : 0;

  const computedE1rm =
    targetExercise.liftKey &&
    !targetExercise.skipRir &&
    targetSet.weightKg > 0 &&
    targetSet.reps > 0
      ? calculateE1rm(targetSet.weightKg, targetSet.reps, safeRir ?? 0)
      : undefined;

  let nextExercises = session.exercises.map((ex, exIdx) => {
    if (exIdx !== pointer.exerciseIndex) return ex;
    return {
      ...ex,
      sets: ex.sets.map((s, setIdx) => {
        if (setIdx !== pointer.setIndex) return s;
        return {
          ...s,
          completed: true,
          skipped: false,
          rir: safeRir,
          ...(computedE1rm !== undefined ? { e1rmKg: computedE1rm } : {}),
        };
      }),
    };
  });

  if (targetExercise.role === 'top') {
    nextExercises = recalculateSiblingBackoffs(
      nextExercises,
      targetExercise.exerciseId,
      targetSet.weightKg,
      safeRir,
      state.userProfile.baseOneRm,
    );
  }

  const nextPointer = findNextIncompletePointer(nextExercises, pointer);

  if (!nextPointer) {
    const updatedSession: ActiveWorkoutSession = {
      ...session,
      exercises: nextExercises,
      awaitingRirForPointer: null,
      restTimer: { ...EMPTY_REST_TIMER },
    };
    return buildFinalizedSessionPatch(state, updatedSession);
  }

  const nextExercise = nextExercises[nextPointer.exerciseIndex];
  const restSeconds = Math.max(0, targetExercise.restSeconds);
  const restTimer: RestTimerState =
    restSeconds > 0
      ? {
          targetEndTimeMs: Date.now() + restSeconds * 1000,
          totalSeconds: restSeconds,
          nextSetPreview: nextExercise
            ? formatNextSetPreview(nextExercise, nextPointer.setIndex)
            : null,
        }
      : { ...EMPTY_REST_TIMER };

  return {
    activeSession: {
      ...session,
      exercises: nextExercises,
      currentPointer: nextPointer,
      awaitingRirForPointer: null,
      restTimer,
    },
  };
}

export interface StartWorkoutOptions {
  applyCnsTrim?: boolean;
  dateISO?: string;
  /** Which session to run; defaults to the classic routine for dayKey. */
  templateId?: string;
  /** Original scheduled templateId before an AI suggestedTemplateId swap. */
  baseTemplateId?: string;
}

export interface SetDraftPatch {
  weightKg?: number;
  reps?: number;
  distanceMeters?: number;
}

export interface LogF45Input {
  dateISO: string;
  dayKey?: DayKey;
  classTitle: string;
  rpe: number;
  lowerBodyImpact: LowerBodyImpact;
  durationMinutes?: number;
  note?: string;
  hiitFormat?: HiitFormat;
  moves?: string[];
}

export interface LogPtInput {
  dateISO: string;
  parts: PtBodyPart[];
  note?: string;
}

export interface AddCoachRequestInput {
  dateISO?: string;
  tags: string[];
  note: string;
}

export interface SaveBodyCheckInInput {
  dateISO?: string;
  /** When true, replaces the entire check-in for dateISO instead of merging with existing fields. */
  replace?: boolean;
  bodyCheckIn?: BodyCheckInData;
  readiness?: ReadinessData;
  jointPain?: JointPainEntry[];
  functionalCheck?: FunctionalCheckData;
  note?: string;
}

export interface SaveDynamicWorkoutLogInput {
  dateISO: string;
  title: string;
  durationMinutes: number;
  note?: string;
  exercises: WeightExerciseLog[];
}

export interface WorkoutStoreActions {
  selectDay: (dayKey: DayKey | null) => void;
  togglePendingCnsTrim: (dayKey: DayKey) => void;
  startWorkout: (dayKey: DayKey, options?: StartWorkoutOptions) => void;
  updateSetDraft: (
    exerciseIndex: number,
    setIndex: number,
    patch: SetDraftPatch,
  ) => void;
  tapCompleteCurrentSet: () => void;
  confirmCurrentSetRir: (rir: number) => void;
  cancelPendingRir: () => void;
  adjustRestTimer: (deltaSeconds: number) => void;
  skipRestTimer: () => void;
  expireRestTimer: () => void;
  jumpToSet: (exerciseIndex: number, setIndex: number) => void;
  skipSet: (exerciseIndex: number, setIndex: number) => void;
  addExtraSet: (exerciseIndex: number) => void;
  swapExerciseAlternative: (exerciseIndex: number) => void;
  toggleWarmupCheck: (exerciseId: string, setNumber: number) => void;
  pauseWorkout: () => void;
  resumeWorkout: () => void;
  discardActiveWorkout: () => void;
  finishWorkout: () => void;
  dismissCompletedSummary: () => void;
  logF45Session: (input: LogF45Input) => void;
  toggleRecoveryCheckItem: (dateISO: string, itemId: string) => void;
  setProgram: (programId: string) => void;
  /** Change one day's slot for the week starting mondayISO only. */
  setWeekSlot: (mondayISO: string, dayKey: DayKey, slot: SlotKind) => void;
  /** Keep this week's layout as the program's default from now on. */
  saveWeekAsDefault: (mondayISO: string) => void;
  /** Drop this week's changes and go back to the default week. */
  resetWeekLayout: (mondayISO: string) => void;
  /** Pick a lift template for a date; null goes back to the recommendation. */
  chooseLiftTemplate: (dateISO: string, templateId: string | null) => void;
  /** Keep the HIIT plan picked for a day, or drop it with null. */
  setHiitPlan: (dateISO: string, plan: HiitPlan | null) => void;
  logPtSession: (input: LogPtInput) => void;
  removePtSession: (dateISO: string) => void;
  toggleMealDone: (dateISO: string, mealId: string) => void;
  /** Swap one line of a meal; picking the line's default food clears the swap. */
  swapMealFood: (
    dateISO: string,
    mealId: string,
    lineId: string,
    foodId: string,
  ) => void;
  /**
   * Replace a whole meal with something the user ate instead. Invalid input
   * changes nothing and comes back with the errors.
   */
  setCustomMeal: (
    dateISO: string,
    mealId: string,
    input: CustomMealInput,
  ) => CustomMealValidation;
  /** Go back to the planned meal, with any earlier swaps. */
  clearCustomMeal: (dateISO: string, mealId: string) => void;
  /** Set the 2-week carb cycling start date and return to automatic week tracking. */
  setDietCycleStartDate: (startDateISO: string) => void;
  /** Pin the active carb cycling week (1 or 2), or pass null for date-based automatic switching. */
  setDietCycleWeekOverride: (week: CarbCycleWeek | null) => void;
  loadDemoData: () => void;
  resetToLiveCleanState: () => void;
  updateUserProfile: (patch: Partial<Omit<UserProfile, 'baseOneRm'>>) => void;
  updateBaseOneRm: (patch: Partial<OneRmMap>) => void;
  saveBodyCheckIn: (input: SaveBodyCheckInInput) => DailyBodyCheckInLog | null;
  updateTrainingGoal: (patch: Partial<TrainingGoalProfile>) => void;
  acceptCycleProposal: (
    proposal: AiCycleProposal,
    chosenPhase?: CyclePhaseId,
    customWeeks?: number,
  ) => ActiveMesocycle | null;
  dismissCycleProposal: (proposalId: string) => void;
  startManualCycle: (
    phase: CyclePhaseId,
    plannedWeeks: number,
    reason?: string,
  ) => ActiveMesocycle | null;
  clearActiveCycle: (summaryNote?: string) => void;
  setCycleWeek: (week: CycleWeek) => void;
  advanceToNextCycle: () => void;
  updateSettings: (patch: Partial<AppSettings>) => void;
  dismissAiPlanRevision: (revision: string) => void;
  restoreAiPlanRevision: (revision: string) => void;
  applyPulledAiPlan: (
    plan: AiPlan | null,
    status: 'loaded' | 'not_found',
    nowIso?: string,
  ) => void;
  applyPulledAiCoachReport: (
    report: AiCoachReport | null,
    status: 'loaded' | 'not_found',
    nowIso?: string,
  ) => void;
  addCoachRequest: (input: AddCoachRequestInput) => CoachRequest | null;
  removeCoachRequest: (requestId: string) => void;
  markLogDateSynced: (dateISO: string) => void;
  markRequestDateSynced: (dateISO: string) => void;
  markProfileSynced: () => void;
  recordSyncPushSuccess: (nowIso?: string) => void;
  recordSyncError: (
    message: string,
    aiPlanFailed?: boolean,
    aiCoachFailed?: boolean,
  ) => void;
  clearSyncError: () => void;
  applyRelayStatePatch: (
    updater: (state: PersistedAppState) => Partial<PersistedAppState> | null,
  ) => void;
  upsertA2uiSurface: (surface: A2UISurface) => A2UISurface | null;
  revertA2uiSurface: (
    surfaceId: A2UISurfaceId,
    options?: { bumpRevision?: boolean },
  ) => A2UISurface | null;
  removeA2uiSurface: (surfaceId: A2UISurfaceId) => void;
  toggleHideA2uiSurface: (surfaceId: A2UISurfaceId, hidden?: boolean) => void;
  upsertDynamicFormSchema: (
    schema: DynamicFormSchemaDef,
  ) => DynamicFormSchemaDef | null;
  removeDynamicFormSchema: (schemaId: string) => void;
  saveDynamicRecord: (record: DynamicRecord) => DynamicRecord | null;
  upsertDailyWorkoutPlan: (
    plan: DailyWorkoutPlan,
  ) => DailyWorkoutPlan | null;
  removeDailyWorkoutPlan: (dateISO: string) => void;
  upsertDailyMealTimeline: (
    timeline: DailyMealTimeline,
  ) => DailyMealTimeline | null;
  removeDailyMealTimeline: (dateISO: string) => void;
  setDietProfile: (profile: DietProfile | null) => DietProfile | null;
  appendChatMessage: (message: ChatMessage) => ChatMessage | null;
  upsertCoachMemory: (memory: CoachMemoryItem) => CoachMemoryItem | null;
  removeCoachMemory: (memoryId: string) => void;
  togglePinCoachMemory: (memoryId: string) => void;
  setChatSessionSummary: (
    summary: ChatSessionSummary | null,
  ) => ChatSessionSummary | null;
  recordAppliedProposal: (
    record: AppliedProposalRecord,
  ) => AppliedProposalRecord | null;
  removeAppliedProposal: (proposalId: string) => void;
  upsertWeightSessionLog: (
    log: WeightSessionLog,
    options?: { clearDraftForDate?: boolean },
  ) => WeightSessionLog | null;
  removeWeightSessionLog: (sessionId: string) => void;
  applyWorkoutLogCompletionTransaction: (params: {
    dateISO: string;
    nextLog: WeightSessionLog;
    removeSessionIds?: readonly string[];
  }) => WeightSessionLog | null;
  restoreWorkoutLogsTransaction: (params: {
    removeSessionIds?: readonly string[];
    restoreLogs?: readonly WeightSessionLog[];
  }) => void;
  saveDynamicWorkoutLog: (
    input: SaveDynamicWorkoutLogInput,
  ) => LastCompletedSummary | null;
  updateLatestWorkoutNote: (sessionId: string, note: string) => void;
  exportBackupJson: () => string;
  importBackupJson: (
    rawJson: string,
  ) => { ok: true } | { ok: false; error: string };
}

export interface WorkoutStoreState extends PersistedAppState {
  isWorkoutOverlayOpen: boolean;
  workoutDraftClearedAtByDate: Record<string, number>;
}

export type WorkoutStore = WorkoutStoreState & WorkoutStoreActions;

export function createWorkoutStore(customStorage?: Storage | null) {
  const storage =
    customStorage === undefined ? resolveDefaultStorage() : customStorage;
  const initialPersisted = loadInitialPersistedState(storage, getLocalTodayIso());

  return create<WorkoutStore>()((set, get) => {
    const commitPersisted = (
      updater: (
        state: WorkoutStore,
      ) => Partial<WorkoutStoreState> | null | undefined,
    ) => {
      let updatedState: WorkoutStore | null = null;
      set((prev) => {
        const patch = updater(prev);
        if (!patch || Object.keys(patch).length === 0) {
          return prev;
        }
        updatedState = { ...prev, ...patch };
        return patch;
      });
      if (updatedState) {
        persistState(storage, updatedState);
      }
    };

    return {
      ...initialPersisted,
      isWorkoutOverlayOpen: false,
      workoutDraftClearedAtByDate: {},

      selectDay: (dayKey) => {
        commitPersisted(() => ({ selectedDayOverride: dayKey }));
      },

      togglePendingCnsTrim: (dayKey) => {
        commitPersisted((state) => ({
          pendingCnsTrimForDay:
            state.pendingCnsTrimForDay === dayKey ? null : dayKey,
        }));
      },

      startWorkout: (dayKey, options) => {
        commitPersisted((state) => {
          const validDate = options?.dateISO
            ? IsoDateSchema.safeParse(options.dateISO)
            : null;
          const dateISO = validDate?.success
            ? validDate.data
            : getLocalTodayIso();

          const template = findTemplateById(options?.templateId);
          const effectiveCycleWeek: CycleWeek =
            state.activeCycle && state.currentCycleWeek === 6
              ? 1
              : state.currentCycleWeek;
          const prescribed = prescribeSession({
            dayKey,
            ...(template ? { template } : {}),
            cycleWeek: effectiveCycleWeek,
            weightLogs: state.weightLogs,
            baseOneRm: state.userProfile.baseOneRm,
            preferAlternatives: state.settings.preferAlternatives,
          });

          if (prescribed.exercises.length === 0) {
            return null;
          }

          let finalPrescribed = prescribed;
          if (state.activeCycle) {
            finalPrescribed = applyMesocycleToSession(
              finalPrescribed,
              state.activeCycle,
              dateISO,
            ).session;
          }

          const shouldTrim =
            (options?.applyCnsTrim ?? state.pendingCnsTrimForDay === dayKey) &&
            !finalPrescribed.isDeloadWeek;
          if (shouldTrim) {
            finalPrescribed = applyHighCnsTrim(finalPrescribed);
          }

          const lookupTemplateId =
            options?.baseTemplateId ?? finalPrescribed.templateId;
          const isLocked = isSessionLockedForAiOverride({
            dateISO,
            dayKey,
            ...(lookupTemplateId !== undefined
              ? { templateId: lookupTemplateId }
              : {}),
            weightLogs: state.weightLogs,
            activeSession: state.activeSession,
          });
          const isDismissed = Boolean(
            state.aiPlan &&
              state.dismissedAiPlanRevisions.includes(state.aiPlan.revision),
          );
          if (!isLocked && !isDismissed && state.aiPlan) {
            const matchedOverride =
              findMatchingAiSessionOverride(state.aiPlan, {
                dateISO,
                dayKey,
                ...(lookupTemplateId !== undefined
                  ? { templateId: lookupTemplateId }
                  : {}),
              }) ??
              (finalPrescribed.templateId &&
              finalPrescribed.templateId !== lookupTemplateId
                ? findMatchingAiSessionOverride(state.aiPlan, {
                    dateISO,
                    dayKey,
                    templateId: finalPrescribed.templateId,
                  })
                : null);

            if (matchedOverride) {
              finalPrescribed = applyAiSessionOverride(
                finalPrescribed,
                matchedOverride,
              ).session;
            }
          }

          const activeExercises = finalPrescribed.exercises.map(
            buildActiveExerciseFromPrescribed,
          );

          const resolvedCycleWeek: CycleWeek = finalPrescribed.isDeloadWeek
            ? 6
            : effectiveCycleWeek;

          const activeSession: ActiveWorkoutSession = {
            id: createSessionId('session'),
            dayKey,
            ...(finalPrescribed.templateId !== undefined
              ? { templateId: finalPrescribed.templateId }
              : {}),
            dateISO,
            title: finalPrescribed.title,
            startedAtMs: Date.now(),
            cycleWeek: resolvedCycleWeek,
            cnsTrimApplied: finalPrescribed.cnsTrimApplied,
            exercises: activeExercises,
            checkedWarmupSteps: {},
            currentPointer: { exerciseIndex: 0, setIndex: 0 },
            awaitingRirForPointer: null,
            restTimer: { ...EMPTY_REST_TIMER },
          };

          return {
            activeSession,
            lastCompletedSummary: null,
            isWorkoutOverlayOpen: true,
          };
        });
      },

      updateSetDraft: (exerciseIndex, setIndex, patch) => {
        commitPersisted((state) => {
          const session = state.activeSession;
          if (!session) return null;

          const exercise = session.exercises[exerciseIndex];
          const targetSet = exercise?.sets[setIndex];
          if (!exercise || !targetSet) return null;

          const nextWeight =
            patch.weightKg !== undefined && Number.isFinite(patch.weightKg)
              ? Math.max(0, Number(patch.weightKg.toFixed(2)))
              : targetSet.weightKg;
          const nextReps =
            patch.reps !== undefined && Number.isFinite(patch.reps)
              ? Math.max(0, Math.round(patch.reps))
              : targetSet.reps;
          const nextDistance =
            patch.distanceMeters !== undefined &&
            Number.isFinite(patch.distanceMeters)
              ? Math.max(0, Math.round(patch.distanceMeters))
              : targetSet.distanceMeters;

          const shouldComputeE1rm =
            targetSet.completed &&
            Boolean(exercise.liftKey) &&
            !exercise.skipRir &&
            nextWeight > 0 &&
            nextReps > 0;
          const nextE1rm = shouldComputeE1rm
            ? calculateE1rm(nextWeight, nextReps, targetSet.rir ?? 0)
            : undefined;

          let nextExercises = session.exercises.map((ex, exIdx) => {
            if (exIdx !== exerciseIndex) return ex;
            return {
              ...ex,
              sets: ex.sets.map((s, sIdx) => {
                if (sIdx !== setIndex) return s;
                const { e1rmKg: _oldE1rm, ...restSet } = s;
                return {
                  ...restSet,
                  weightKg: nextWeight,
                  reps: nextReps,
                  ...(nextDistance !== undefined
                    ? { distanceMeters: nextDistance }
                    : {}),
                  ...(nextE1rm !== undefined ? { e1rmKg: nextE1rm } : {}),
                };
              }),
            };
          });

          if (targetSet.completed && exercise.role === 'top') {
            nextExercises = recalculateSiblingBackoffs(
              nextExercises,
              exercise.exerciseId,
              nextWeight,
              targetSet.rir,
              state.userProfile.baseOneRm,
            );
          }

          return {
            activeSession: {
              ...session,
              exercises: nextExercises,
              restTimer: refreshRestPreview(
                session.restTimer,
                nextExercises,
                session.currentPointer,
              ),
            },
          };
        });
      },

      tapCompleteCurrentSet: () => {
        commitPersisted((state) => {
          const session = state.activeSession;
          if (!session) return null;

          const pointer = session.currentPointer;
          const exercise = session.exercises[pointer.exerciseIndex];
          const currentSet = exercise?.sets[pointer.setIndex];
          if (!exercise || !isSetOpen(currentSet)) {
            return null;
          }

          if (exercise.skipRir) {
            return commitSetWithRir(state, pointer, null);
          }

          return {
            activeSession: {
              ...session,
              awaitingRirForPointer: { ...pointer },
            },
          };
        });
      },

      confirmCurrentSetRir: (rir) => {
        commitPersisted((state) => {
          const session = state.activeSession;
          if (!session) return null;
          const pointer =
            session.awaitingRirForPointer ?? session.currentPointer;
          return commitSetWithRir(state, pointer, rir);
        });
      },

      cancelPendingRir: () => {
        commitPersisted((state) => {
          const session = state.activeSession;
          if (!session || session.awaitingRirForPointer === null) return null;
          return {
            activeSession: {
              ...session,
              awaitingRirForPointer: null,
            },
          };
        });
      },

      adjustRestTimer: (deltaSeconds) => {
        commitPersisted((state) => {
          const session = state.activeSession;
          if (
            !session ||
            session.restTimer.targetEndTimeMs === null ||
            !Number.isFinite(deltaSeconds)
          ) {
            return null;
          }

          const safeDelta = Math.round(deltaSeconds);
          const nextEndMs =
            session.restTimer.targetEndTimeMs + safeDelta * 1000;
          if (nextEndMs <= Date.now()) {
            return {
              activeSession: {
                ...session,
                restTimer: { ...EMPTY_REST_TIMER },
              },
            };
          }

          const remaining = Math.ceil((nextEndMs - Date.now()) / 1000);
          const nextTotalSeconds = Math.max(
            remaining,
            session.restTimer.totalSeconds + safeDelta,
            1,
          );

          return {
            activeSession: {
              ...session,
              restTimer: {
                ...session.restTimer,
                targetEndTimeMs: nextEndMs,
                totalSeconds: nextTotalSeconds,
              },
            },
          };
        });
      },

      skipRestTimer: () => {
        commitPersisted((state) => {
          const session = state.activeSession;
          if (!session || session.restTimer.targetEndTimeMs === null) {
            return null;
          }
          return {
            activeSession: {
              ...session,
              restTimer: { ...EMPTY_REST_TIMER },
            },
          };
        });
      },

      expireRestTimer: () => {
        commitPersisted((state) => {
          const session = state.activeSession;
          if (!session || session.restTimer.targetEndTimeMs === null) {
            return null;
          }
          return {
            activeSession: {
              ...session,
              restTimer: { ...EMPTY_REST_TIMER },
            },
          };
        });
      },

      jumpToSet: (exerciseIndex, setIndex) => {
        commitPersisted((state) => {
          const session = state.activeSession;
          if (!session) return null;
          const target = session.exercises[exerciseIndex]?.sets[setIndex];
          if (!target) return null;

          return {
            activeSession: {
              ...session,
              currentPointer: { exerciseIndex, setIndex },
              awaitingRirForPointer: null,
            },
          };
        });
      },

      skipSet: (exerciseIndex, setIndex) => {
        commitPersisted((state) => {
          const session = state.activeSession;
          if (!session) return null;
          const target = session.exercises[exerciseIndex]?.sets[setIndex];
          if (!target) return null;

          const nextExercises = session.exercises.map((ex, exIdx) => {
            if (exIdx !== exerciseIndex) return ex;
            return {
              ...ex,
              sets: ex.sets.map((s, sIdx) => {
                if (sIdx !== setIndex) return s;
                const { e1rmKg: _removedE1rm, ...restSet } = s;
                return {
                  ...restSet,
                  completed: false,
                  skipped: true,
                  rir: null,
                };
              }),
            };
          });

          const nextOpen = findNextIncompletePointer(nextExercises, {
            exerciseIndex,
            setIndex,
          });

          if (!nextOpen) {
            const finalizedSession: ActiveWorkoutSession = {
              ...session,
              exercises: nextExercises,
              awaitingRirForPointer: null,
              restTimer: { ...EMPTY_REST_TIMER },
            };
            return buildFinalizedSessionPatch(state, finalizedSession);
          }

          const currentEx =
            nextExercises[session.currentPointer.exerciseIndex];
          const currentSet = currentEx?.sets[session.currentPointer.setIndex];
          const shouldMovePointer =
            (session.currentPointer.exerciseIndex === exerciseIndex &&
              session.currentPointer.setIndex === setIndex) ||
            !isSetOpen(currentSet);
          const resolvedPointer = shouldMovePointer
            ? nextOpen
            : session.currentPointer;

          return {
            activeSession: {
              ...session,
              exercises: nextExercises,
              currentPointer: resolvedPointer,
              awaitingRirForPointer: null,
              restTimer: refreshRestPreview(
                session.restTimer,
                nextExercises,
                resolvedPointer,
              ),
            },
          };
        });
      },

      addExtraSet: (exerciseIndex) => {
        commitPersisted((state) => {
          const session = state.activeSession;
          if (!session) return null;
          const targetExercise = session.exercises[exerciseIndex];
          if (!targetExercise) return null;

          const lastSet = targetExercise.sets[targetExercise.sets.length - 1];
          const newSet: ActiveSetDraft = {
            setNumber: targetExercise.sets.length + 1,
            weightKg: lastSet?.weightKg ?? 0,
            reps: lastSet?.reps ?? targetExercise.repsMin,
            ...(lastSet?.distanceMeters !== undefined
              ? { distanceMeters: lastSet.distanceMeters }
              : {}),
            rir: null,
            completed: false,
            skipped: false,
          };

          const nextExercises = session.exercises.map((ex, exIdx) =>
            exIdx === exerciseIndex
              ? { ...ex, sets: [...ex.sets, newSet] }
              : ex,
          );

          return {
            activeSession: {
              ...session,
              exercises: nextExercises,
            },
          };
        });
      },

      swapExerciseAlternative: (exerciseIndex) => {
        commitPersisted((state) => {
          const session = state.activeSession;
          if (!session) return null;

          const targetExercise = session.exercises[exerciseIndex];
          if (!targetExercise) return null;

          const def = findExerciseById(targetExercise.exerciseId);
          if (!def?.alternative) return null;

          const nextUseAlt = !targetExercise.usedAlternative;
          const nextPreferAlternatives: Record<string, boolean> = {
            ...state.settings.preferAlternatives,
            [targetExercise.exerciseId]: nextUseAlt,
          };

          const sessionTemplate = findTemplateById(session.templateId);
          const effectiveCycleWeek: CycleWeek =
            state.activeCycle && session.cycleWeek === 6
              ? 1
              : session.cycleWeek;
          let prescribed = prescribeSession({
            dayKey: session.dayKey,
            ...(sessionTemplate ? { template: sessionTemplate } : {}),
            cycleWeek: effectiveCycleWeek,
            weightLogs: state.weightLogs,
            baseOneRm: state.userProfile.baseOneRm,
            preferAlternatives: nextPreferAlternatives,
          });
          if (state.activeCycle) {
            prescribed = applyMesocycleToSession(
              prescribed,
              state.activeCycle,
              session.dateISO,
            ).session;
          }
          if (session.cnsTrimApplied && !prescribed.isDeloadWeek) {
            prescribed = applyHighCnsTrim(prescribed);
          }

          const matchedPrescribed = prescribed.exercises.find(
            (item) => item.definition.id === targetExercise.exerciseId,
          );
          if (!matchedPrescribed) return null;

          const nextExercises = session.exercises.map((ex, idx) => {
            if (idx !== exerciseIndex) return ex;
            return {
              ...ex,
              activeName: matchedPrescribed.activeName,
              usedAlternative: matchedPrescribed.usedAlternative,
              activeEquipment: matchedPrescribed.activeEquipment,
              activeUnit: matchedPrescribed.activeUnit,
              progressionBadge: matchedPrescribed.progressionBadge,
              progressionReason: matchedPrescribed.progressionReason,
              lastSessionSummary: matchedPrescribed.lastSessionSummary,
              sets: ex.sets.map((s) =>
                !s.completed && !s.skipped
                  ? { ...s, weightKg: matchedPrescribed.prescribedWeightKg }
                  : s,
              ),
            };
          });

          return {
            activeSession: {
              ...session,
              exercises: nextExercises,
              restTimer: refreshRestPreview(
                session.restTimer,
                nextExercises,
                session.currentPointer,
              ),
            },
            settings: {
              ...state.settings,
              preferAlternatives: nextPreferAlternatives,
            },
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      toggleWarmupCheck: (exerciseId, setNumber) => {
        commitPersisted((state) => {
          const session = state.activeSession;
          if (!session) return null;

          const existing = session.checkedWarmupSteps[exerciseId] ?? [];
          const hasStep = existing.includes(setNumber);
          const nextSteps = hasStep
            ? existing.filter((step) => step !== setNumber)
            : [...existing, setNumber].sort((a, b) => a - b);

          return {
            activeSession: {
              ...session,
              checkedWarmupSteps: {
                ...session.checkedWarmupSteps,
                [exerciseId]: nextSteps,
              },
            },
          };
        });
      },

      pauseWorkout: () => {
        set({ isWorkoutOverlayOpen: false });
      },

      resumeWorkout: () => {
        if (!get().activeSession) return;
        set({ isWorkoutOverlayOpen: true });
      },

      discardActiveWorkout: () => {
        commitPersisted((state) => {
          if (!state.activeSession && !state.isWorkoutOverlayOpen) return null;
          return {
            activeSession: null,
            isWorkoutOverlayOpen: false,
          };
        });
      },

      finishWorkout: () => {
        commitPersisted((state) => {
          if (!state.activeSession) return null;
          return buildFinalizedSessionPatch(state, state.activeSession);
        });
      },

      dismissCompletedSummary: () => {
        commitPersisted((state) => {
          if (!state.lastCompletedSummary) return null;
          return { lastCompletedSummary: null };
        });
      },

      logF45Session: (input) => {
        commitPersisted((state) => {
          const validDate = IsoDateSchema.safeParse(input.dateISO);
          if (!validDate.success) return null;

          const dayKey = input.dayKey ?? getDayKeyFromIsoDate(validDate.data);
          const safeRpe = Number.isFinite(input.rpe)
            ? clamp(Math.round(input.rpe), 1, 10)
            : 7;
          const safeDuration =
            input.durationMinutes !== undefined &&
            Number.isFinite(input.durationMinutes) &&
            input.durationMinutes >= 0
              ? Math.round(input.durationMinutes)
              : undefined;
          const existingIndex = state.f45Logs.findIndex(
            (item) => item.dateISO === validDate.data,
          );

          const previous =
            existingIndex >= 0 ? state.f45Logs[existingIndex] : undefined;
          const entry: F45SessionLog = {
            id:
              existingIndex >= 0
                ? (state.f45Logs[existingIndex]?.id ?? createSessionId('f45'))
                : createSessionId('f45'),
            dateISO: validDate.data,
            dayKey,
            classTitle: input.classTitle.trim() || 'F45 세션',
            rpe: safeRpe,
            lowerBodyImpact: input.lowerBodyImpact,
            ...(safeDuration !== undefined
              ? { durationMinutes: safeDuration }
              : {}),
            ...(input.note !== undefined && input.note.trim() !== ''
              ? { note: input.note.trim() }
              : {}),
            // Editing a log without a plan keeps the plan it was saved with.
            ...(input.hiitFormat
              ? { hiitFormat: input.hiitFormat }
              : previous?.hiitFormat
                ? { hiitFormat: previous.hiitFormat }
                : {}),
            ...(input.moves && input.moves.length > 0
              ? { moves: [...input.moves] }
              : previous?.moves
                ? { moves: [...previous.moves] }
                : {}),
          };

          const nextLogs =
            existingIndex >= 0
              ? state.f45Logs.map((item, idx) =>
                  idx === existingIndex ? entry : item,
                )
              : [...state.f45Logs, entry];

          return {
            f45Logs: nextLogs,
            syncMeta: markLogDatePending(state.syncMeta, validDate.data),
          };
        });
      },

      toggleRecoveryCheckItem: (dateISO, itemId) => {
        commitPersisted((state) => {
          const validDate = IsoDateSchema.safeParse(dateISO);
          if (!validDate.success) return null;

          const existingIndex = state.recoveryLogs.findIndex(
            (item) => item.dateISO === validDate.data,
          );

          if (existingIndex < 0) {
            const created: RecoveryCheckLog = {
              id: createSessionId('recovery'),
              dateISO: validDate.data,
              dayKey: getDayKeyFromIsoDate(validDate.data),
              checkedItemIds: [itemId],
            };
            return {
              recoveryLogs: [...state.recoveryLogs, created],
              syncMeta: markLogDatePending(state.syncMeta, validDate.data),
            };
          }

          const existing = state.recoveryLogs[existingIndex];
          if (!existing) return null;

          const alreadyChecked = existing.checkedItemIds.includes(itemId);
          const nextCheckedIds = alreadyChecked
            ? existing.checkedItemIds.filter((id) => id !== itemId)
            : [...existing.checkedItemIds, itemId];

          const nextLogs = state.recoveryLogs.map((item, idx) =>
            idx === existingIndex
              ? { ...item, checkedItemIds: nextCheckedIds }
              : item,
          );

          return {
            recoveryLogs: nextLogs,
            syncMeta: markLogDatePending(state.syncMeta, validDate.data),
          };
        });
      },

      setProgram: (programId) => {
        commitPersisted((state) => {
          const program = getProgram(programId);
          if (program.id === state.programId) return null;
          // Day picks and this-week changes belong to the old program.
          return {
            programId: program.id,
            weekLayoutOverrides: {},
            liftChoices: {},
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      setWeekSlot: (mondayISO, dayKey, slot) => {
        commitPersisted((state) => {
          if (!IsoDateSchema.safeParse(mondayISO).success) return null;
          const program = getProgram(state.programId);
          const current: WeekLayout = state.weekLayoutOverrides[mondayISO] ?? {
            ...(state.customDefaultWeeks[program.id] ?? program.defaultWeek),
          };
          if (current[dayKey] === slot) return null;
          return {
            weekLayoutOverrides: {
              ...state.weekLayoutOverrides,
              [mondayISO]: { ...current, [dayKey]: slot },
            },
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      saveWeekAsDefault: (mondayISO) => {
        commitPersisted((state) => {
          const layout = state.weekLayoutOverrides[mondayISO];
          if (!layout) return null;
          const program = getProgram(state.programId);
          const { [mondayISO]: _saved, ...restOverrides } =
            state.weekLayoutOverrides;
          return {
            customDefaultWeeks: {
              ...state.customDefaultWeeks,
              [program.id]: { ...layout },
            },
            weekLayoutOverrides: restOverrides,
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      resetWeekLayout: (mondayISO) => {
        commitPersisted((state) => {
          if (!state.weekLayoutOverrides[mondayISO]) return null;
          const { [mondayISO]: _dropped, ...restOverrides } =
            state.weekLayoutOverrides;
          return {
            weekLayoutOverrides: restOverrides,
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      chooseLiftTemplate: (dateISO, templateId) => {
        commitPersisted((state) => {
          if (!IsoDateSchema.safeParse(dateISO).success) return null;
          const { [dateISO]: _previous, ...rest } = state.liftChoices;
          if (templateId === null) {
            return state.liftChoices[dateISO] ? { liftChoices: rest } : null;
          }
          const program = getProgram(state.programId);
          if (!program.templates.some((t) => t.id === templateId)) return null;
          return { liftChoices: { ...rest, [dateISO]: templateId } };
        });
      },

      setHiitPlan: (dateISO, plan) => {
        commitPersisted((state) => {
          if (!IsoDateSchema.safeParse(dateISO).success) return null;
          const { [dateISO]: _previous, ...rest } = state.hiitPlans;
          if (plan === null) {
            return state.hiitPlans[dateISO] ? { hiitPlans: rest } : null;
          }
          // Old plans are only needed until the day passes; keep two weeks.
          const cutoff = addIsoDays(getLocalTodayIso(), -14);
          const kept = Object.fromEntries(
            Object.entries(rest).filter(([date]) => date >= cutoff),
          );
          return { hiitPlans: { ...kept, [dateISO]: plan } };
        });
      },

      logPtSession: (input) => {
        commitPersisted((state) => {
          const validDate = IsoDateSchema.safeParse(input.dateISO);
          if (!validDate.success) return null;
          const parts = input.parts.length > 0
            ? [...new Set(input.parts)]
            : [...DEFAULT_PT_PARTS];
          const existing = state.ptLogs.find(
            (log) => log.dateISO === validDate.data,
          );
          const note = input.note?.trim();
          const entry: PtSessionLog = {
            id: existing?.id ?? createSessionId('pt'),
            dateISO: validDate.data,
            dayKey: getDayKeyFromIsoDate(validDate.data),
            parts,
            ...(note ? { note } : {}),
          };
          return {
            ptLogs: existing
              ? state.ptLogs.map((log) => (log === existing ? entry : log))
              : [...state.ptLogs, entry],
            syncMeta: markLogDatePending(state.syncMeta, validDate.data),
          };
        });
      },

      removePtSession: (dateISO) => {
        commitPersisted((state) => {
          if (!state.ptLogs.some((log) => log.dateISO === dateISO)) return null;
          return {
            ptLogs: state.ptLogs.filter((log) => log.dateISO !== dateISO),
            syncMeta: markLogDatePending(state.syncMeta, dateISO),
          };
        });
      },

      toggleMealDone: (dateISO, mealId) => {
        commitPersisted((state) => {
          const draft = getDietDraft(state.dietLogs, dateISO, state.dietCycle);
          if (!draft) return null;
          const plan = getMealPlanById(draft.planId);
          if (!plan?.meals.some((meal) => meal.id === mealId)) return null;
          const current = draft.meals[mealId] ?? { done: false, picks: {} };
          return {
            dietLogs: upsertDietLog(state.dietLogs, {
              ...draft,
              meals: {
                ...draft.meals,
                [mealId]: { ...current, done: !current.done },
              },
            }),
            syncMeta: markLogDatePending(state.syncMeta, draft.dateISO),
          };
        });
      },

      swapMealFood: (dateISO, mealId, lineId, foodId) => {
        commitPersisted((state) => {
          const draft = getDietDraft(state.dietLogs, dateISO, state.dietCycle);
          if (!draft) return null;
          const meal = getMealPlanById(draft.planId)?.meals.find(
            (m) => m.id === mealId,
          );
          const line = meal?.lines.find((l) => l.id === lineId);
          if (!line) return null;
          const resolved = resolveLineFood(line, { [lineId]: foodId });
          if (resolved.id !== foodId) return null;

          const current = draft.meals[mealId] ?? { done: false, picks: {} };
          const { [lineId]: _old, ...otherPicks } = current.picks;
          const picks =
            foodId === line.defaultFoodId
              ? otherPicks
              : { ...otherPicks, [lineId]: foodId };
          return {
            dietLogs: upsertDietLog(state.dietLogs, {
              ...draft,
              meals: { ...draft.meals, [mealId]: { ...current, picks } },
            }),
            syncMeta: markLogDatePending(state.syncMeta, draft.dateISO),
          };
        });
      },

      setCustomMeal: (dateISO, mealId, input) => {
        const result = validateCustomMeal(input);
        if (!result.ok) return result;
        commitPersisted((state) => {
          const draft = getDietDraft(state.dietLogs, dateISO, state.dietCycle);
          if (!draft) return null;
          const plan = getMealPlanById(draft.planId);
          if (!plan?.meals.some((meal) => meal.id === mealId)) return null;
          const current = draft.meals[mealId] ?? { done: false, picks: {} };
          return {
            dietLogs: upsertDietLog(state.dietLogs, {
              ...draft,
              meals: {
                ...draft.meals,
                [mealId]: { ...current, custom: result.value },
              },
            }),
            syncMeta: markLogDatePending(state.syncMeta, draft.dateISO),
          };
        });
        return result;
      },

      clearCustomMeal: (dateISO, mealId) => {
        commitPersisted((state) => {
          const draft = getDietDraft(state.dietLogs, dateISO, state.dietCycle);
          const current = draft?.meals[mealId];
          if (!draft || !current?.custom) return null;
          const { custom: _custom, ...rest } = current;
          return {
            dietLogs: upsertDietLog(state.dietLogs, {
              ...draft,
              meals: { ...draft.meals, [mealId]: rest },
            }),
            syncMeta: markLogDatePending(state.syncMeta, draft.dateISO),
          };
        });
      },

      setDietCycleStartDate: (startDateISO) => {
        commitPersisted((state) => {
          const validDate = IsoDateSchema.safeParse(startDateISO);
          if (!validDate.success) return null;
          const nextDietCycle: DietCycleConfig = {
            startDateISO: validDate.data,
            weekOverride: null,
          };
          const todayISO = getLocalTodayIso();
          return {
            dietCycle: nextDietCycle,
            dietLogs: rebindTodayDietLog(state.dietLogs, todayISO, nextDietCycle),
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      setDietCycleWeekOverride: (week) => {
        commitPersisted((state) => {
          if (state.dietCycle.weekOverride === week) return null;
          const nextDietCycle: DietCycleConfig = {
            ...state.dietCycle,
            weekOverride: week,
          };
          const todayISO = getLocalTodayIso();
          return {
            dietCycle: nextDietCycle,
            dietLogs: rebindTodayDietLog(state.dietLogs, todayISO, nextDietCycle),
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      loadDemoData: () => {
        commitPersisted((state) => ({
          ...buildDefaultDemoPersistedState(getLocalTodayIso(), state.settings),
          // The chosen program, saved week, goal and diet cycle schedule are preferences, not records.
          programId: state.programId,
          customDefaultWeeks: state.customDefaultWeeks,
          dietCycle: state.dietCycle,
          trainingGoal: cloneTrainingGoal(state.trainingGoal),
          isWorkoutOverlayOpen: false,
          workoutDraftClearedAtByDate: {},
        }));
      },

      resetToLiveCleanState: () => {
        commitPersisted((state) => ({
          ...buildCleanPersistedState(state.settings),
          // The chosen program, saved week, goal and diet cycle schedule are preferences, not records.
          programId: state.programId,
          customDefaultWeeks: state.customDefaultWeeks,
          dietCycle: state.dietCycle,
          trainingGoal: cloneTrainingGoal(state.trainingGoal),
          isWorkoutOverlayOpen: false,
          workoutDraftClearedAtByDate: {},
        }));
      },

      updateUserProfile: (patch) => {
        commitPersisted((state) => {
          const nextHeight =
            patch.heightCm !== undefined &&
            Number.isFinite(patch.heightCm) &&
            patch.heightCm > 0
              ? Number(patch.heightCm.toFixed(1))
              : state.userProfile.heightCm;
          const nextWeight =
            patch.weightKg !== undefined &&
            Number.isFinite(patch.weightKg) &&
            patch.weightKg > 0
              ? Number(patch.weightKg.toFixed(1))
              : state.userProfile.weightKg;
          const nextBodyFat =
            patch.bodyFatPct !== undefined && Number.isFinite(patch.bodyFatPct)
              ? clamp(Number(patch.bodyFatPct.toFixed(1)), 0, 100)
              : state.userProfile.bodyFatPct;

          return {
            userProfile: {
              ...state.userProfile,
              heightCm: nextHeight,
              weightKg: nextWeight,
              bodyFatPct: nextBodyFat,
            },
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      updateBaseOneRm: (patch) => {
        commitPersisted((state) => {
          const sanitizeRm = (val: number | undefined, fallback: number) =>
            val !== undefined && Number.isFinite(val) && val >= 0
              ? Number(val.toFixed(1))
              : fallback;

          return {
            userProfile: {
              ...state.userProfile,
              baseOneRm: {
                bench: sanitizeRm(patch.bench, state.userProfile.baseOneRm.bench),
                squat: sanitizeRm(patch.squat, state.userProfile.baseOneRm.squat),
                deadlift: sanitizeRm(
                  patch.deadlift,
                  state.userProfile.baseOneRm.deadlift,
                ),
                ohp: sanitizeRm(patch.ohp, state.userProfile.baseOneRm.ohp),
              },
            },
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      saveBodyCheckIn: (input) => {
        const validDate = input.dateISO
          ? IsoDateSchema.safeParse(input.dateISO)
          : null;
        if (input.dateISO !== undefined && !validDate?.success) {
          return null;
        }
        const dateISO = validDate?.success ? validDate.data : getLocalTodayIso();
        const shouldReplace = Boolean(input.replace);

        const incomingBodyCheckIn = sanitizeBodyCheckInData(input.bodyCheckIn);
        const incomingReadiness = sanitizeReadinessData(input.readiness);
        const incomingJointPain =
          input.jointPain !== undefined
            ? sanitizeJointPainList(input.jointPain)
            : undefined;
        const incomingFunctionalCheck = sanitizeFunctionalCheckData(
          input.functionalCheck,
        );

        let committedLog: DailyBodyCheckInLog | null = null;

        commitPersisted((state) => {
          const existing = state.bodyCheckInLogs[dateISO];

          const mergedBodyCheckIn = shouldReplace
            ? incomingBodyCheckIn
            : existing?.bodyCheckIn || incomingBodyCheckIn
              ? {
                  ...(existing?.bodyCheckIn ?? {}),
                  ...(incomingBodyCheckIn ?? {}),
                }
              : undefined;

          const mergedReadiness = shouldReplace
            ? incomingReadiness
            : existing?.readiness || incomingReadiness
              ? {
                  ...(existing?.readiness ?? {}),
                  ...(incomingReadiness ?? {}),
                }
              : undefined;

          let mergedJointPain: JointPainEntry[];
          if (shouldReplace) {
            mergedJointPain = incomingJointPain ?? [];
          } else if (incomingJointPain !== undefined) {
            const byArea = new Map<JointPainEntry['area'], JointPainEntry>();
            for (const entry of existing?.jointPain ?? []) {
              byArea.set(entry.area, entry);
            }
            for (const entry of incomingJointPain) {
              byArea.set(entry.area, entry);
            }
            mergedJointPain = Array.from(byArea.values());
          } else {
            mergedJointPain = existing?.jointPain
              ? [...existing.jointPain]
              : [];
          }

          const mergedFunctionalCheck = shouldReplace
            ? incomingFunctionalCheck
            : existing?.functionalCheck || incomingFunctionalCheck
              ? {
                  ...(existing?.functionalCheck ?? {}),
                  ...(incomingFunctionalCheck ?? {}),
                }
              : undefined;

          const mergedNote =
            input.note !== undefined
              ? input.note.trim().slice(0, 300) || undefined
              : shouldReplace
                ? undefined
                : existing?.note;

          const savedLog: DailyBodyCheckInLog = {
            dateISO,
            updatedAt: new Date().toISOString(),
            ...(mergedBodyCheckIn && Object.keys(mergedBodyCheckIn).length > 0
              ? { bodyCheckIn: mergedBodyCheckIn }
              : {}),
            ...(mergedReadiness && Object.keys(mergedReadiness).length > 0
              ? { readiness: mergedReadiness }
              : {}),
            jointPain: mergedJointPain,
            ...(mergedFunctionalCheck &&
            Object.keys(mergedFunctionalCheck).length > 0
              ? { functionalCheck: mergedFunctionalCheck }
              : {}),
            ...(mergedNote ? { note: mergedNote } : {}),
          };
          committedLog = savedLog;

          const nextLogs: Record<string, DailyBodyCheckInLog> = {
            ...state.bodyCheckInLogs,
            [dateISO]: savedLog,
          };

          const todayISO = getLocalTodayIso();
          const isCurrentOrFuture = dateISO >= todayISO;

          const prevLatestWeight = findLatestBodyMetricField(
            state.bodyCheckInLogs,
            (entry) => entry.bodyCheckIn?.weightKg,
          );
          const nextLatestWeight = findLatestBodyMetricField(
            nextLogs,
            (entry) => entry.bodyCheckIn?.weightKg,
          );
          let nextWeightKg = state.userProfile.weightKg;
          if (isCurrentOrFuture && nextLatestWeight?.dateISO === dateISO) {
            nextWeightKg = nextLatestWeight.value;
          } else if (
            prevLatestWeight?.dateISO === dateISO &&
            nextLatestWeight?.dateISO !== dateISO &&
            nextLatestWeight !== null
          ) {
            nextWeightKg = nextLatestWeight.value;
          }

          const prevLatestBodyFat = findLatestBodyMetricField(
            state.bodyCheckInLogs,
            (entry) => entry.bodyCheckIn?.bodyFatPct,
          );
          const nextLatestBodyFat = findLatestBodyMetricField(
            nextLogs,
            (entry) => entry.bodyCheckIn?.bodyFatPct,
          );
          let nextBodyFatPct = state.userProfile.bodyFatPct;
          if (isCurrentOrFuture && nextLatestBodyFat?.dateISO === dateISO) {
            nextBodyFatPct = nextLatestBodyFat.value;
          } else if (
            prevLatestBodyFat?.dateISO === dateISO &&
            nextLatestBodyFat?.dateISO !== dateISO &&
            nextLatestBodyFat !== null
          ) {
            nextBodyFatPct = nextLatestBodyFat.value;
          }

          const profileChanged =
            nextWeightKg !== state.userProfile.weightKg ||
            nextBodyFatPct !== state.userProfile.bodyFatPct;

          return {
            bodyCheckInLogs: nextLogs,
            ...(profileChanged
              ? {
                  userProfile: {
                    ...state.userProfile,
                    weightKg: nextWeightKg,
                    bodyFatPct: nextBodyFatPct,
                  },
                }
              : {}),
            syncMeta: markLogDatePending(state.syncMeta, dateISO, true),
          };
        });

        return committedLog;
      },

      updateTrainingGoal: (patch) => {
        commitPersisted((state) => {
          const parsedPrimary =
            patch.primary !== undefined
              ? TrainingGoalPrimarySchema.safeParse(patch.primary)
              : null;
          const nextPrimary = parsedPrimary?.success
            ? parsedPrimary.data
            : state.trainingGoal.primary;

          const parsedSex =
            patch.sexForBenchmarks !== undefined
              ? BenchmarkSexSchema.safeParse(patch.sexForBenchmarks)
              : null;
          const nextSex = parsedSex?.success
            ? parsedSex.data
            : state.trainingGoal.sexForBenchmarks;

          const parsedWeeks =
            patch.preferredBlockWeeks !== undefined
              ? PreferredBlockWeeksSchema.safeParse(patch.preferredBlockWeeks)
              : null;
          const nextWeeks = parsedWeeks?.success
            ? parsedWeeks.data
            : state.trainingGoal.preferredBlockWeeks;

          let nextFocusMuscles = state.trainingGoal.focusMuscles;
          if (patch.focusMuscles !== undefined) {
            const validSet = new Set<string>(MUSCLE_GROUP_ORDER);
            const deduped = Array.from(
              new Set(patch.focusMuscles.filter((m) => validSet.has(m))),
            );
            nextFocusMuscles = deduped.slice(0, 2);
          }

          return {
            trainingGoal: {
              primary: nextPrimary,
              focusMuscles: nextFocusMuscles,
              sexForBenchmarks: nextSex,
              preferredBlockWeeks: nextWeeks,
            },
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      acceptCycleProposal: (proposal, chosenPhase, customWeeks) => {
        const targetPhase = chosenPhase ?? proposal.recommendedPhase;
        const parsedPhase = CyclePhaseIdSchema.safeParse(targetPhase);
        if (!parsedPhase.success || !proposal.proposalId.trim()) {
          return null;
        }
        const phase = parsedPhase.data;
        const rawWeeks = customWeeks ?? proposal.plannedWeeks;
        const plannedWeeks = clamp(
          Number.isFinite(rawWeeks) ? Math.round(rawWeeks) : proposal.plannedWeeks,
          1,
          8,
        );
        const todayISO = getLocalTodayIso();
        const matchedAlt = proposal.alternatives.find(
          (alt) => alt.phase === phase,
        );
        const reason =
          phase !== proposal.recommendedPhase && matchedAlt
            ? matchedAlt.title
            : proposal.title;

        let createdCycle: ActiveMesocycle | null = null;

        commitPersisted((state) => {
          const nextHistory = state.activeCycle
            ? [
                closeActiveCycleToHistory(
                  state.activeCycle,
                  todayISO,
                  `${CYCLE_PHASE_META[phase].label} 전환으로 마감`,
                ),
                ...state.cycleHistory,
              ]
            : state.cycleHistory;

          const nextCycle: ActiveMesocycle = {
            id: createSessionId('cycle'),
            phase,
            startDateISO: todayISO,
            plannedWeeks,
            startedBy: 'ai_proposal',
            proposalId: proposal.proposalId,
            reason: reason.trim() || `${CYCLE_PHASE_META[phase].label} 제안 수락`,
          };
          createdCycle = nextCycle;

          return {
            activeCycle: nextCycle,
            cycleHistory: nextHistory,
            dismissedCycleProposalIds: state.dismissedCycleProposalIds.filter(
              (id) => id !== proposal.proposalId,
            ),
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });

        return createdCycle;
      },

      dismissCycleProposal: (proposalId) => {
        const trimmed = proposalId.trim();
        if (!trimmed) return;
        commitPersisted((state) => {
          if (state.dismissedCycleProposalIds.includes(trimmed)) {
            return null;
          }
          return {
            dismissedCycleProposalIds: [
              ...state.dismissedCycleProposalIds,
              trimmed,
            ],
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      startManualCycle: (phase, plannedWeeks, reason) => {
        const parsedPhase = CyclePhaseIdSchema.safeParse(phase);
        if (!parsedPhase.success) return null;
        const safePhase = parsedPhase.data;
        const safeWeeks = clamp(
          Number.isFinite(plannedWeeks)
            ? Math.round(plannedWeeks)
            : CYCLE_PHASE_META[safePhase].defaultWeeks,
          1,
          8,
        );
        const todayISO = getLocalTodayIso();
        const trimmedReason =
          reason?.trim() || `${CYCLE_PHASE_META[safePhase].label} 수동 시작`;

        let createdCycle: ActiveMesocycle | null = null;

        commitPersisted((state) => {
          const nextHistory = state.activeCycle
            ? [
                closeActiveCycleToHistory(
                  state.activeCycle,
                  todayISO,
                  `${CYCLE_PHASE_META[safePhase].label} 전환으로 마감`,
                ),
                ...state.cycleHistory,
              ]
            : state.cycleHistory;

          const nextCycle: ActiveMesocycle = {
            id: createSessionId('cycle'),
            phase: safePhase,
            startDateISO: todayISO,
            plannedWeeks: safeWeeks,
            startedBy: 'manual',
            reason: trimmedReason,
          };
          createdCycle = nextCycle;

          return {
            activeCycle: nextCycle,
            cycleHistory: nextHistory,
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });

        return createdCycle;
      },

      clearActiveCycle: (summaryNote) => {
        const todayISO = getLocalTodayIso();
        commitPersisted((state) => {
          if (!state.activeCycle) return null;
          const closed = closeActiveCycleToHistory(
            state.activeCycle,
            todayISO,
            summaryNote?.trim() || '기본 모드로 되돌리기',
          );
          return {
            activeCycle: null,
            cycleHistory: [closed, ...state.cycleHistory],
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      setCycleWeek: (week) => {
        commitPersisted((state) => ({
          currentCycleWeek: week,
          syncMeta: markProfileDirty(state.syncMeta),
        }));
      },

      advanceToNextCycle: () => {
        commitPersisted((state) => ({
          currentCycleWeek: ((state.currentCycleWeek % 6) + 1) as CycleWeek,
          syncMeta: markProfileDirty(state.syncMeta),
        }));
      },

      updateSettings: (patch) => {
        commitPersisted((state) => ({
          settings: {
            ...state.settings,
            ...patch,
            preferAlternatives: patch.preferAlternatives
              ? { ...patch.preferAlternatives }
              : state.settings.preferAlternatives,
          },
        }));
      },

      dismissAiPlanRevision: (revision) => {
        commitPersisted((state) => {
          if (!revision || state.dismissedAiPlanRevisions.includes(revision)) {
            return null;
          }
          return {
            dismissedAiPlanRevisions: [
              ...state.dismissedAiPlanRevisions,
              revision,
            ],
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      restoreAiPlanRevision: (revision) => {
        commitPersisted((state) => {
          if (!state.dismissedAiPlanRevisions.includes(revision)) {
            return null;
          }
          return {
            dismissedAiPlanRevisions: state.dismissedAiPlanRevisions.filter(
              (item) => item !== revision,
            ),
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      applyPulledAiPlan: (plan, status, nowIso = new Date().toISOString()) => {
        commitPersisted((state) => {
          if (status === 'not_found' || !plan) {
            return {
              syncMeta: {
                ...state.syncMeta,
                lastPullAt: nowIso,
                lastAiPlanStatus: 'not_found',
                lastError: null,
              },
            };
          }

          const isNewRevision = state.aiPlan?.revision !== plan.revision;
          return {
            aiPlan: plan,
            syncMeta: {
              ...state.syncMeta,
              lastPullAt: nowIso,
              lastAiPlanStatus: 'loaded',
              lastAiPlanAppliedAt:
                isNewRevision || !state.syncMeta.lastAiPlanAppliedAt
                  ? nowIso
                  : state.syncMeta.lastAiPlanAppliedAt,
              lastError: null,
            },
          };
        });
      },

      applyPulledAiCoachReport: (
        report,
        status,
        nowIso = new Date().toISOString(),
      ) => {
        commitPersisted((state) => {
          if (status === 'not_found' || !report) {
            return {
              syncMeta: {
                ...state.syncMeta,
                lastPullAt: nowIso,
                lastAiCoachStatus: 'not_found',
                lastError: null,
              },
            };
          }

          const isNewRevision =
            state.aiCoachReport?.revision !== report.revision;
          return {
            aiCoachReport: report,
            syncMeta: {
              ...state.syncMeta,
              lastPullAt: nowIso,
              lastAiCoachStatus: 'loaded',
              lastAiCoachAppliedAt:
                isNewRevision || !state.syncMeta.lastAiCoachAppliedAt
                  ? nowIso
                  : state.syncMeta.lastAiCoachAppliedAt,
              lastError: null,
            },
          };
        });
      },

      addCoachRequest: (input) => {
        const cleanedTags = Array.from(
          new Set(
            input.tags
              .map((tag) => tag.trim())
              .filter((tag) => tag.length > 0),
          ),
        );
        const trimmedNote = input.note.trim();
        if (cleanedTags.length === 0 && trimmedNote.length === 0) {
          return null;
        }

        const validDate = input.dateISO
          ? IsoDateSchema.safeParse(input.dateISO)
          : null;
        const dateISO = validDate?.success
          ? validDate.data
          : getLocalTodayIso();

        const created: CoachRequest = {
          id: createSessionId('req'),
          createdAt: new Date().toISOString(),
          dateISO,
          tags: cleanedTags,
          note: trimmedNote,
        };

        commitPersisted((state) => ({
          coachRequests: [created, ...state.coachRequests],
          syncMeta: markRequestDatePending(state.syncMeta, dateISO),
        }));

        return created;
      },

      removeCoachRequest: (requestId) => {
        commitPersisted((state) => {
          const target = state.coachRequests.find(
            (item) => item.id === requestId,
          );
          if (!target) return null;
          return {
            coachRequests: state.coachRequests.filter(
              (item) => item.id !== requestId,
            ),
            syncMeta: markRequestDatePending(state.syncMeta, target.dateISO),
          };
        });
      },

      markLogDateSynced: (dateISO) => {
        commitPersisted((state) => {
          if (!state.syncMeta.pendingLogDates.includes(dateISO)) return null;
          return {
            syncMeta: {
              ...state.syncMeta,
              pendingLogDates: state.syncMeta.pendingLogDates.filter(
                (item) => item !== dateISO,
              ),
            },
          };
        });
      },

      markRequestDateSynced: (dateISO) => {
        commitPersisted((state) => {
          if (!state.syncMeta.pendingRequestDates.includes(dateISO)) {
            return null;
          }
          return {
            syncMeta: {
              ...state.syncMeta,
              pendingRequestDates: state.syncMeta.pendingRequestDates.filter(
                (item) => item !== dateISO,
              ),
            },
          };
        });
      },

      markProfileSynced: () => {
        commitPersisted((state) => {
          if (!state.syncMeta.profileDirty) return null;
          return {
            syncMeta: {
              ...state.syncMeta,
              profileDirty: false,
            },
          };
        });
      },

      recordSyncPushSuccess: (nowIso = new Date().toISOString()) => {
        commitPersisted((state) => ({
          syncMeta: {
            ...state.syncMeta,
            lastPushAt: nowIso,
            lastError: null,
          },
        }));
      },

      recordSyncError: (
        message,
        aiPlanFailed = false,
        aiCoachFailed = false,
      ) => {
        commitPersisted((state) => ({
          syncMeta: {
            ...state.syncMeta,
            lastError: message,
            ...(aiPlanFailed ? { lastAiPlanStatus: 'error' as const } : {}),
            ...(aiCoachFailed ? { lastAiCoachStatus: 'error' as const } : {}),
          },
        }));
      },

      clearSyncError: () => {
        commitPersisted((state) => {
          if (!state.syncMeta.lastError) return null;
          return {
            syncMeta: {
              ...state.syncMeta,
              lastError: null,
            },
          };
        });
      },

      applyRelayStatePatch: (updater) => {
        commitPersisted((state) => updater(state));
      },

      upsertA2uiSurface: (surface) => {
        const parsed = A2UISurfaceSchema.safeParse(surface);
        if (!parsed.success) return null;
        if (findSecretIssuesInPayload(parsed.data, 'a2ui_surface').length > 0) {
          return null;
        }
        const storedSurface = cloneDeep(parsed.data);
        commitPersisted((state) => {
          const prevSurface = state.a2uiSurfaces[storedSurface.surfaceId];
          if (
            prevSurface &&
            JSON.stringify(prevSurface) === JSON.stringify(storedSurface)
          ) {
            return null;
          }
          const prevHistory =
            state.a2uiSurfaceHistory[storedSurface.surfaceId] ?? [];
          const nextHistory = prevSurface
            ? [cloneDeep(prevSurface), ...prevHistory].slice(0, 5)
            : prevHistory;

          return {
            a2uiSurfaces: {
              ...state.a2uiSurfaces,
              [storedSurface.surfaceId]: storedSurface,
            },
            a2uiSurfaceHistory: {
              ...state.a2uiSurfaceHistory,
              [storedSurface.surfaceId]: nextHistory,
            },
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
        return cloneDeep(storedSurface);
      },

      revertA2uiSurface: (surfaceId, options) => {
        const parsedId = A2UISurfaceIdSchema.safeParse(surfaceId);
        if (!parsedId.success) return null;
        let restored: A2UISurface | null = null;
        commitPersisted((state) => {
          const history = state.a2uiSurfaceHistory[parsedId.data] ?? [];
          const [previous, ...remaining] = history;
          if (!previous) return null;
          const current = state.a2uiSurfaces[parsedId.data];
          const clonedPrevious = cloneDeep(previous);
          if (options?.bumpRevision) {
            const currentRev = current?.revision ?? 0;
            clonedPrevious.revision = Math.max(
              clonedPrevious.revision,
              currentRev + 1,
            );
            let nextMs = Date.now();
            for (const ts of [current?.updatedAt, clonedPrevious.updatedAt]) {
              if (!ts) continue;
              const parsedMs = Date.parse(ts);
              if (Number.isFinite(parsedMs) && parsedMs >= nextMs) {
                nextMs = parsedMs + 1;
              }
            }
            clonedPrevious.updatedAt = new Date(nextMs).toISOString();
          }
          restored = clonedPrevious;
          return {
            a2uiSurfaces: {
              ...state.a2uiSurfaces,
              [parsedId.data]: clonedPrevious,
            },
            a2uiSurfaceHistory: {
              ...state.a2uiSurfaceHistory,
              [parsedId.data]: remaining,
            },
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
        return restored ? cloneDeep(restored) : null;
      },

      removeA2uiSurface: (surfaceId) => {
        const parsedId = A2UISurfaceIdSchema.safeParse(surfaceId);
        if (!parsedId.success) return;
        commitPersisted((state) => {
          if (!state.a2uiSurfaces[parsedId.data]) return null;
          const nextSurfaces = { ...state.a2uiSurfaces };
          delete nextSurfaces[parsedId.data];
          const nextHistory = { ...state.a2uiSurfaceHistory };
          delete nextHistory[parsedId.data];
          return {
            a2uiSurfaces: nextSurfaces,
            a2uiSurfaceHistory: nextHistory,
            hiddenA2uiSurfaceIds: state.hiddenA2uiSurfaceIds.filter(
              (id) => id !== parsedId.data,
            ),
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      toggleHideA2uiSurface: (surfaceId, hidden) => {
        const parsedId = A2UISurfaceIdSchema.safeParse(surfaceId);
        if (!parsedId.success) return;
        commitPersisted((state) => {
          const currentlyHidden = state.hiddenA2uiSurfaceIds.includes(
            parsedId.data,
          );
          const shouldHide = hidden ?? !currentlyHidden;
          if (shouldHide === currentlyHidden) return null;
          const nextHidden = shouldHide
            ? [...state.hiddenA2uiSurfaceIds, parsedId.data]
            : state.hiddenA2uiSurfaceIds.filter((id) => id !== parsedId.data);
          return {
            hiddenA2uiSurfaceIds: nextHidden,
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      upsertDynamicFormSchema: (schema) => {
        const parsed = DynamicFormSchemaDefSchema.safeParse(schema);
        if (!parsed.success) return null;
        if (
          findSecretIssuesInPayload(parsed.data, 'dynamic_form_schema').length >
          0
        ) {
          return null;
        }
        const validSchema = parsed.data;
        commitPersisted((state) => ({
          dynamicFormSchemas: {
            ...state.dynamicFormSchemas,
            [validSchema.schemaId]: validSchema,
          },
          syncMeta: markProfileDirty(state.syncMeta),
        }));
        return validSchema;
      },

      removeDynamicFormSchema: (schemaId) => {
        if (!schemaId.trim()) return;
        commitPersisted((state) => {
          if (!Object.prototype.hasOwnProperty.call(state.dynamicFormSchemas, schemaId)) {
            return null;
          }
          const nextSchemas = { ...state.dynamicFormSchemas };
          delete nextSchemas[schemaId];
          return {
            dynamicFormSchemas: nextSchemas,
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      saveDynamicRecord: (record) => {
        const parsed = DynamicRecordSchema.safeParse(record);
        if (!parsed.success) return null;
        if (
          findSecretIssuesInPayload(parsed.data, 'dynamic_record').length > 0
        ) {
          return null;
        }

        let savedRecord: DynamicRecord | null = null;
        commitPersisted((state) => {
          const schema = state.dynamicFormSchemas[parsed.data.schemaId];
          let finalValues = parsed.data.values;
          if (schema) {
            const validation = validateDynamicFormValues(
              schema,
              parsed.data.values,
            );
            if (!validation.ok) {
              return null;
            }
            finalValues = validation.values;
          }

          const nextRecord: DynamicRecord = cloneDeep({
            ...parsed.data,
            recordId: parsed.data.recordId ?? createSessionId('dyn'),
            values: finalValues,
          });
          savedRecord = nextRecord;

          const exists = state.dynamicRecords.some(
            (item) => item.recordId && item.recordId === nextRecord.recordId,
          );
          const nextRecords = exists
            ? state.dynamicRecords.map((item) =>
                item.recordId === nextRecord.recordId ? nextRecord : item,
              )
            : [nextRecord, ...state.dynamicRecords];

          return {
            dynamicRecords: nextRecords,
            syncMeta: markLogDatePending(state.syncMeta, nextRecord.dateISO),
          };
        });

        return savedRecord ? cloneDeep(savedRecord) : null;
      },

      upsertDailyWorkoutPlan: (plan) => {
        const parsed = DailyWorkoutPlanSchema.safeParse(plan);
        if (!parsed.success) return null;
        if (
          findSecretIssuesInPayload(parsed.data, 'daily_workout_plan').length >
          0
        ) {
          return null;
        }
        const validPlan = parsed.data;
        commitPersisted((state) => ({
          dailyWorkoutPlans: {
            ...state.dailyWorkoutPlans,
            [validPlan.dateISO]: validPlan,
          },
          syncMeta: markLogDatePending(state.syncMeta, validPlan.dateISO),
        }));
        return validPlan;
      },

      removeDailyWorkoutPlan: (dateISO) => {
        if (!dateISO.trim()) return;
        commitPersisted((state) => {
          if (!Object.prototype.hasOwnProperty.call(state.dailyWorkoutPlans, dateISO)) {
            return null;
          }
          const nextPlans = { ...state.dailyWorkoutPlans };
          delete nextPlans[dateISO];
          return {
            dailyWorkoutPlans: nextPlans,
            syncMeta: markLogDatePending(state.syncMeta, dateISO),
          };
        });
      },

      upsertDailyMealTimeline: (timeline) => {
        const parsed = DailyMealTimelineSchema.safeParse(timeline);
        if (!parsed.success) return null;
        if (
          findSecretIssuesInPayload(parsed.data, 'daily_meal_timeline').length >
          0
        ) {
          return null;
        }
        const validTimeline = parsed.data;
        commitPersisted((state) => ({
          dailyMealTimelines: {
            ...state.dailyMealTimelines,
            [validTimeline.dateISO]: validTimeline,
          },
          syncMeta: markLogDatePending(state.syncMeta, validTimeline.dateISO),
        }));
        return validTimeline;
      },

      removeDailyMealTimeline: (dateISO) => {
        if (!dateISO.trim()) return;
        commitPersisted((state) => {
          if (!Object.prototype.hasOwnProperty.call(state.dailyMealTimelines, dateISO)) {
            return null;
          }
          const nextTimelines = { ...state.dailyMealTimelines };
          delete nextTimelines[dateISO];
          return {
            dailyMealTimelines: nextTimelines,
            syncMeta: markLogDatePending(state.syncMeta, dateISO),
          };
        });
      },

      setDietProfile: (profile) => {
        if (profile === null) {
          commitPersisted((state) => ({
            dietProfile: null,
            syncMeta: markProfileDirty(state.syncMeta),
          }));
          return null;
        }
        const parsed = DietProfileSchema.safeParse(profile);
        if (!parsed.success) return null;
        if (findSecretIssuesInPayload(parsed.data, 'diet_profile').length > 0) {
          return null;
        }
        const validProfile = parsed.data;
        commitPersisted((state) => ({
          dietProfile: validProfile,
          syncMeta: markProfileDirty(state.syncMeta),
        }));
        return validProfile;
      },

      appendChatMessage: (message) => {
        const parsed = ChatMessageSchema.safeParse(message);
        if (!parsed.success) return null;
        if (findSecretIssuesInPayload(parsed.data, 'chat_message').length > 0) {
          return null;
        }
        const storedMessage = cloneDeep(parsed.data);
        commitPersisted((state) => {
          const exists = state.chatMessages.some(
            (item) => item.messageId === storedMessage.messageId,
          );
          const nextMessages = exists
            ? state.chatMessages.map((item) =>
                item.messageId === storedMessage.messageId
                  ? storedMessage
                  : item,
              )
            : [...state.chatMessages, storedMessage];
          return {
            chatMessages: nextMessages,
          };
        });
        return cloneDeep(storedMessage);
      },

      upsertCoachMemory: (memory) => {
        const parsed = CoachMemoryItemSchema.safeParse(memory);
        if (!parsed.success) return null;
        if (findSecretIssuesInPayload(parsed.data, 'coach_memory').length > 0) {
          return null;
        }
        const storedMemory = cloneDeep(parsed.data);
        commitPersisted((state) => {
          const exists = state.coachMemories.some(
            (item) => item.memoryId === storedMemory.memoryId,
          );
          const nextMemories = exists
            ? state.coachMemories.map((item) =>
                item.memoryId === storedMemory.memoryId ? storedMemory : item,
              )
            : [storedMemory, ...state.coachMemories];
          return {
            coachMemories: nextMemories,
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
        return cloneDeep(storedMemory);
      },

      removeCoachMemory: (memoryId) => {
        if (!memoryId.trim()) return;
        commitPersisted((state) => {
          const exists = state.coachMemories.some(
            (item) => item.memoryId === memoryId,
          );
          if (!exists) return null;
          return {
            coachMemories: state.coachMemories.filter(
              (item) => item.memoryId !== memoryId,
            ),
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      togglePinCoachMemory: (memoryId) => {
        if (!memoryId.trim()) return;
        const nowIso = new Date().toISOString();
        commitPersisted((state) => {
          const target = state.coachMemories.find(
            (item) => item.memoryId === memoryId,
          );
          if (!target) return null;
          return {
            coachMemories: state.coachMemories.map((item) =>
              item.memoryId === memoryId
                ? { ...item, pinned: !item.pinned, updatedAt: nowIso }
                : item,
            ),
            syncMeta: markProfileDirty(state.syncMeta),
          };
        });
      },

      setChatSessionSummary: (summary) => {
        if (summary === null) {
          commitPersisted((state) => ({
            chatSessionSummary: null,
            syncMeta: markProfileDirty(state.syncMeta),
          }));
          return null;
        }
        const parsed = ChatSessionSummarySchema.safeParse(summary);
        if (!parsed.success) return null;
        if (
          findSecretIssuesInPayload(parsed.data, 'chat_session_summary')
            .length > 0
        ) {
          return null;
        }
        const storedSummary = cloneDeep(parsed.data);
        commitPersisted((state) => ({
          chatSessionSummary: storedSummary,
          syncMeta: markProfileDirty(state.syncMeta),
        }));
        return cloneDeep(storedSummary);
      },

      recordAppliedProposal: (record) => {
        const parsed = AppliedProposalRecordSchema.safeParse(record);
        if (!parsed.success) return null;
        if (
          findSecretIssuesInPayload(parsed.data, 'applied_proposal').length > 0
        ) {
          return null;
        }
        const storedRecord = cloneDeep(parsed.data);
        commitPersisted((state) => ({
          appliedProposals: {
            ...state.appliedProposals,
            [storedRecord.proposalId]: storedRecord,
          },
        }));
        return cloneDeep(storedRecord);
      },

      removeAppliedProposal: (proposalId) => {
        const trimmed = proposalId.trim();
        if (!trimmed) return;
        commitPersisted((state) => {
          if (
            !Object.prototype.hasOwnProperty.call(
              state.appliedProposals,
              trimmed,
            )
          ) {
            return null;
          }
          const nextApplied = { ...state.appliedProposals };
          delete nextApplied[trimmed];
          return {
            appliedProposals: nextApplied,
          };
        });
      },

      upsertWeightSessionLog: (log, options) => {
        if (findPrototypePollutionPaths(log, 'workout_session').length > 0) {
          return null;
        }
        const parsed = WeightSessionLogSchema.safeParse(log);
        if (!parsed.success) return null;
        if (findSecretIssuesInPayload(parsed.data, 'workout_session').length > 0) {
          return null;
        }
        const storedLog = cloneDeep(parsed.data);
        commitPersisted((state) => {
          const exists = state.weightLogs.some((item) => item.id === storedLog.id);
          const nextWeightLogs = exists
            ? state.weightLogs.map((item) =>
                item.id === storedLog.id ? storedLog : item,
              )
            : [...state.weightLogs, storedLog];
          const shouldClearActive =
            Boolean(options?.clearDraftForDate) &&
            state.activeSession?.dateISO === storedLog.dateISO;
          return {
            weightLogs: nextWeightLogs,
            ...(shouldClearActive
              ? { activeSession: null, isWorkoutOverlayOpen: false }
              : {}),
            ...(options?.clearDraftForDate
              ? {
                  workoutDraftClearedAtByDate: {
                    ...state.workoutDraftClearedAtByDate,
                    [storedLog.dateISO]:
                      (state.workoutDraftClearedAtByDate[storedLog.dateISO] ??
                        0) + 1,
                  },
                }
              : {}),
            syncMeta: markLogDatePending(state.syncMeta, storedLog.dateISO, true),
          };
        });
        return cloneDeep(storedLog);
      },

      removeWeightSessionLog: (sessionId) => {
        const trimmed = sessionId.trim();
        if (!trimmed) return;
        commitPersisted((state) => {
          const target = state.weightLogs.find((item) => item.id === trimmed);
          if (!target) return null;
          return {
            weightLogs: state.weightLogs.filter((item) => item.id !== trimmed),
            syncMeta: markLogDatePending(state.syncMeta, target.dateISO, true),
          };
        });
      },

      applyWorkoutLogCompletionTransaction: (params) => {
        if (
          findPrototypePollutionPaths(params.nextLog, 'workout_session').length > 0
        ) {
          return null;
        }
        const parsed = WeightSessionLogSchema.safeParse(params.nextLog);
        if (!parsed.success) return null;
        if (
          findSecretIssuesInPayload(parsed.data, 'workout_session').length > 0
        ) {
          return null;
        }
        const storedLog = cloneDeep(parsed.data);
        const removeSet = new Set(params.removeSessionIds ?? []);
        removeSet.delete(storedLog.id);

        commitPersisted((state) => {
          const filtered = state.weightLogs.filter(
            (item) => !removeSet.has(item.id),
          );
          const exists = filtered.some((item) => item.id === storedLog.id);
          const nextWeightLogs = exists
            ? filtered.map((item) =>
                item.id === storedLog.id ? storedLog : item,
              )
            : [...filtered, storedLog];

          const historicalPeakOneRm = extractHistoricalMaxLiftE1rms(
            state.weightLogs.filter(
              (item) => item.id !== storedLog.id && !removeSet.has(item.id),
            ),
            state.userProfile.baseOneRm,
          );
          const sessionPeakOneRm = extractHistoricalMaxLiftE1rms([storedLog], {
            bench: 0,
            squat: 0,
            deadlift: 0,
            ohp: 0,
          });
          const updatedOneRm = extractCurrentLiftE1rms(
            nextWeightLogs,
            state.userProfile.baseOneRm,
          );
          const newPrLabels: string[] = [];
          (['bench', 'squat', 'deadlift', 'ohp'] as const).forEach((lift) => {
            if (sessionPeakOneRm[lift] > historicalPeakOneRm[lift]) {
              newPrLabels.push(
                `${LIFT_LABELS[lift]} e1RM ${sessionPeakOneRm[lift]}kg`,
              );
            }
          });
          const sbdTotalKg = roundToHalf(
            updatedOneRm.bench + updatedOneRm.squat + updatedOneRm.deadlift,
          );
          let completedSetCount = 0;
          let totalTonnage = 0;
          for (const ex of storedLog.exercises) {
            for (const set of ex.sets) {
              if (!set.completed) continue;
              completedSetCount += 1;
              totalTonnage += set.weightKg * set.actualReps;
            }
          }
          const summary: LastCompletedSummary = {
            sessionId: storedLog.id,
            dateISO: storedLog.dateISO,
            dayKey: storedLog.dayKey,
            title: storedLog.title,
            tonnageKg: Math.round(totalTonnage),
            completedSetCount,
            durationMinutes: storedLog.durationMinutes ?? 0,
            newPrLabels,
            updatedOneRm,
            sbdTotalKg,
          };

          const shouldClearActive =
            state.activeSession?.dateISO === params.dateISO;

          return {
            weightLogs: nextWeightLogs,
            lastCompletedSummary: summary,
            ...(shouldClearActive
              ? { activeSession: null, isWorkoutOverlayOpen: false }
              : {}),
            workoutDraftClearedAtByDate: {
              ...state.workoutDraftClearedAtByDate,
              [params.dateISO]:
                (state.workoutDraftClearedAtByDate[params.dateISO] ?? 0) + 1,
            },
            syncMeta: markLogDatePending(
              state.syncMeta,
              storedLog.dateISO,
              true,
            ),
          };
        });

        return cloneDeep(storedLog);
      },

      restoreWorkoutLogsTransaction: (params) => {
        const removeSet = new Set(params.removeSessionIds ?? []);
        const validRestoreLogs: WeightSessionLog[] = [];
        for (const candidate of params.restoreLogs ?? []) {
          if (
            findPrototypePollutionPaths(candidate, 'workout_session').length > 0
          ) {
            continue;
          }
          const parsed = WeightSessionLogSchema.safeParse(candidate);
          if (!parsed.success) continue;
          if (
            findSecretIssuesInPayload(parsed.data, 'workout_session').length > 0
          ) {
            continue;
          }
          validRestoreLogs.push(cloneDeep(parsed.data));
        }

        commitPersisted((state) => {
          let nextWeightLogs = state.weightLogs.filter(
            (item) => !removeSet.has(item.id),
          );
          let nextSyncMeta = state.syncMeta;
          for (const removed of state.weightLogs) {
            if (removeSet.has(removed.id)) {
              nextSyncMeta = markLogDatePending(
                nextSyncMeta,
                removed.dateISO,
                true,
              );
            }
          }
          for (const restored of validRestoreLogs) {
            const exists = nextWeightLogs.some(
              (item) => item.id === restored.id,
            );
            nextWeightLogs = exists
              ? nextWeightLogs.map((item) =>
                  item.id === restored.id ? restored : item,
                )
              : [...nextWeightLogs, restored];
            nextSyncMeta = markLogDatePending(
              nextSyncMeta,
              restored.dateISO,
              true,
            );
          }
          return {
            weightLogs: nextWeightLogs,
            syncMeta: nextSyncMeta,
          };
        });
      },

      saveDynamicWorkoutLog: (input) => {
        const validDate = IsoDateSchema.safeParse(input.dateISO);
        const dateISO = validDate.success ? validDate.data : getLocalTodayIso();
        const dayKey = getDayKeyFromIsoDate(dateISO);
        const trimmedTitle = input.title.trim() || '오늘의 운동';
        const durationMinutes = Math.max(
          1,
          Math.round(Number.isFinite(input.durationMinutes) ? input.durationMinutes : 1),
        );

        let completedSetCount = 0;
        let totalTonnage = 0;
        const cleanExercises: WeightExerciseLog[] = [];

        for (const ex of input.exercises) {
          const resolvedLiftKey =
            ex.liftKey ?? inferPrimaryLiftKey(ex.exerciseId, ex.exerciseName);
          const completedSets: CompletedSetLog[] = [];
          for (const set of ex.sets) {
            if (!set.completed) continue;
            const safeSetNumber = Math.max(
              1,
              Math.round(Number.isFinite(set.setNumber) ? set.setNumber : completedSets.length + 1),
            );
            const safeWeight = Math.max(
              0,
              Number((Number.isFinite(set.weightKg) ? set.weightKg : 0).toFixed(2)),
            );
            const safeReps = Math.max(
              0,
              Math.round(Number.isFinite(set.actualReps) ? set.actualReps : 0),
            );
            const safeRir =
              set.rir === null || set.rir === undefined
                ? null
                : Number.isFinite(set.rir)
                  ? clamp(Number(set.rir.toFixed(1)), 0, 10)
                  : null;
            const computedE1rm =
              set.e1rmKg !== undefined &&
              Number.isFinite(set.e1rmKg) &&
              set.e1rmKg > 0
                ? Number(set.e1rmKg.toFixed(2))
                : resolvedLiftKey && safeWeight > 0 && safeReps > 0
                  ? calculateE1rm(safeWeight, safeReps, safeRir ?? 0)
                  : undefined;
            completedSetCount += 1;
            totalTonnage += safeWeight * safeReps;
            completedSets.push({
              setNumber: safeSetNumber,
              weightKg: safeWeight,
              actualReps: safeReps,
              ...(set.distanceMeters !== undefined &&
              Number.isFinite(set.distanceMeters)
                ? { distanceMeters: Math.max(0, Math.round(set.distanceMeters)) }
                : {}),
              rir: safeRir,
              completed: true,
              ...(computedE1rm !== undefined && computedE1rm > 0
                ? { e1rmKg: computedE1rm }
                : {}),
            });
          }
          if (completedSets.length === 0) continue;
          cleanExercises.push({
            ...ex,
            ...(resolvedLiftKey ? { liftKey: resolvedLiftKey } : {}),
            sets: completedSets,
          });
        }

        if (completedSetCount === 0 || cleanExercises.length === 0) {
          return null;
        }

        const sessionId = createSessionId('dyn_session');
        let createdSummary: LastCompletedSummary | null = null;

        commitPersisted((state) => {
          const nowIso = new Date().toISOString();
          const rawSessionLog: WeightSessionLog = {
            id: sessionId,
            dateISO,
            dayKey,
            cycleWeek: state.currentCycleWeek,
            title: trimmedTitle,
            sessionKind: 'ai_dynamic',
            durationMinutes,
            ...(input.note?.trim() ? { note: input.note.trim().slice(0, 300) } : {}),
            updatedAt: nowIso,
            exercises: cleanExercises,
          };

          const parsedSession = WeightSessionLogSchema.safeParse(rawSessionLog);
          if (!parsedSession.success) {
            return null;
          }
          const sessionLog = parsedSession.data;

          const historicalPeakOneRm = extractHistoricalMaxLiftE1rms(
            state.weightLogs,
            state.userProfile.baseOneRm,
          );
          const sessionPeakOneRm = extractHistoricalMaxLiftE1rms(
            [sessionLog],
            { bench: 0, squat: 0, deadlift: 0, ohp: 0 },
          );
          const nextWeightLogs = [...state.weightLogs, sessionLog];
          const updatedOneRm = extractCurrentLiftE1rms(
            nextWeightLogs,
            state.userProfile.baseOneRm,
          );

          const newPrLabels: string[] = [];
          (['bench', 'squat', 'deadlift', 'ohp'] as const).forEach((lift) => {
            if (sessionPeakOneRm[lift] > historicalPeakOneRm[lift]) {
              newPrLabels.push(`${LIFT_LABELS[lift]} e1RM ${sessionPeakOneRm[lift]}kg`);
            }
          });

          const sbdTotalKg = roundToHalf(
            updatedOneRm.bench + updatedOneRm.squat + updatedOneRm.deadlift,
          );

          const summary: LastCompletedSummary = {
            sessionId,
            dateISO,
            dayKey,
            title: trimmedTitle,
            tonnageKg: Math.round(totalTonnage),
            completedSetCount,
            durationMinutes,
            newPrLabels,
            updatedOneRm,
            sbdTotalKg,
          };
          createdSummary = summary;

          return {
            weightLogs: nextWeightLogs,
            lastCompletedSummary: summary,
            syncMeta: markLogDatePending(state.syncMeta, dateISO, true),
          };
        });

        return createdSummary;
      },

      updateLatestWorkoutNote: (sessionId, note) => {
        const trimmed = note.trim().slice(0, 300);
        if (!sessionId.trim() || !trimmed) return;
        commitPersisted((state) => {
          const target = state.weightLogs.find((item) => item.id === sessionId);
          if (!target) return null;
          const prevMs = target.updatedAt ? Date.parse(target.updatedAt) : 0;
          const nextMs = Math.max(
            Date.now(),
            Number.isFinite(prevMs) ? prevMs + 1 : Date.now(),
          );
          const nextUpdatedAt = new Date(nextMs).toISOString();
          return {
            weightLogs: state.weightLogs.map((item) =>
              item.id === sessionId
                ? { ...item, note: trimmed, updatedAt: nextUpdatedAt }
                : item,
            ),
            syncMeta: markLogDatePending(state.syncMeta, target.dateISO),
          };
        });
      },

      exportBackupJson: () => {
        return JSON.stringify(extractPersistedState(get()), null, 2);
      },

      importBackupJson: (rawJson) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawJson);
        } catch {
          return {
            ok: false,
            error: '올바른 JSON 백업 파일 형식이 아니에요',
          };
        }

        if (findPrototypePollutionPaths(parsed, 'backup').length > 0) {
          return {
            ok: false,
            error: '허용되지 않는 키가 포함된 백업은 가져올 수 없어요',
          };
        }

        const rawSecretIssues = findSecretIssuesInPayload(
          parsed,
          'backup',
        ).filter((issue) => !LEGACY_IGNORED_BACKUP_SECRET_PATHS.has(issue.path));
        if (rawSecretIssues.length > 0) {
          return {
            ok: false,
            error: '민감한 키 또는 토큰이 포함된 백업은 가져올 수 없어요',
          };
        }

        const validated = PersistedAppStateSchema.safeParse(parsed);
        if (!validated.success) {
          return {
            ok: false,
            error: '백업 데이터 형식이 현재 앱 버전과 맞지 않아요',
          };
        }

        if (findSecretIssuesInPayload(validated.data, 'backup').length > 0) {
          return {
            ok: false,
            error: '민감한 키 또는 토큰이 포함된 백업은 가져올 수 없어요',
          };
        }

        commitPersisted(() => ({
          ...validated.data,
          isWorkoutOverlayOpen: false,
        }));

        return { ok: true };
      },
    };
  });
}

export const useWorkoutStore = createWorkoutStore();
