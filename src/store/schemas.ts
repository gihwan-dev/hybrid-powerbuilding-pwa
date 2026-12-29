import {
  A2UISurfaceIdSchema,
  A2UISurfaceSchema,
  AiActivityStepSchema,
  ChatMessageSchema,
  ChatSessionSummarySchema,
  CoachMemoryCategorySchema,
  CoachMemoryItemSchema,
  DailyMealTimelineSchema,
  DailyWorkoutPlanSchema,
  DietProfileSchema,
  DynamicFormSchemaDefSchema,
  DynamicFormSchemaIdSchema,
  DynamicRecordSchema,
  IsoTimestampSchema,
  WorkoutLogCompletionSchema,
  WorkoutLogMergeModeSchema,
  WorkoutLogSessionKindSchema,
  findPrototypePollutionPaths,
  isForbiddenPrototypeKey,
} from '@liftlog/sync-protocol';
import { z } from 'zod';
import {
  AiCoachReportSchema,
  CoachRequestSchema,
} from '../domain/ai-coach';
import {
  AiPlanSchema,
  DEFAULT_SYNC_META,
  SyncMetaSchema,
} from '../domain/ai-plan';
import {
  DEFAULT_TRAINING_GOAL_PROFILE,
  DailyBodyCheckInLogSchema,
  TrainingGoalProfileSchema,
} from '../domain/body-metrics';
import {
  ActiveMesocycleSchema,
  MesocycleHistoryEntrySchema,
} from '../domain/mesocycle';
import {
  CUSTOM_MEAL_LIMITS,
  CUSTOM_MEAL_NAME_MAX,
  DEFAULT_DIET_CYCLE_CONFIG,
  type CustomMeal,
  type DietCycleConfig,
} from '../domain/diet';
import type { HiitPlan } from '../domain/hiit-builder';
import { DEFAULT_PROGRAM_ID } from '../domain/program';
import type {
  CycleWeek,
  DayKey,
  EquipmentType,
  ExerciseUnit,
  F45SessionLog,
  LiftKey,
  LowerBodyImpact,
  OneRmMap,
  PtBodyPart,
  PtSessionLog,
  RecoveryCheckLog,
  SlotKind,
  WeekLayout,
  SetRole,
  UserProfile,
  WeightSessionLog,
} from '../domain/types';

export const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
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

export const DayKeySchema = z.enum([
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
]) satisfies z.ZodType<DayKey>;

export const CycleWeekSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
]) satisfies z.ZodType<CycleWeek>;

export const SetRoleSchema = z.enum([
  'top',
  'backoff',
  'primer',
  'accessory',
  'carry',
]) satisfies z.ZodType<SetRole>;

export const LiftKeySchema = z.enum([
  'bench',
  'squat',
  'deadlift',
  'ohp',
]) satisfies z.ZodType<LiftKey>;

export const LowerBodyImpactSchema = z.enum([
  'low',
  'medium',
  'high',
]) satisfies z.ZodType<LowerBodyImpact>;

export const ExerciseUnitSchema = z.enum([
  'kg',
  'kg_added',
  'kg_per_hand',
  'kg_meters',
]) satisfies z.ZodType<ExerciseUnit>;

export const EquipmentTypeSchema = z.enum([
  'barbell',
  'dumbbell',
  'bodyweight',
  'cable',
  'machine',
  'trapbar',
]) satisfies z.ZodType<EquipmentType>;

export const OneRmMapSchema = z.object({
  bench: z.number().min(0),
  squat: z.number().min(0),
  deadlift: z.number().min(0),
  ohp: z.number().min(0),
}) satisfies z.ZodType<OneRmMap>;

export const UserProfileSchema = z.object({
  heightCm: z.number().positive(),
  weightKg: z.number().positive(),
  bodyFatPct: z.number().min(0).max(100),
  baseOneRm: OneRmMapSchema,
}) satisfies z.ZodType<UserProfile>;

export const CompletedSetLogSchema = z.object({
  setNumber: z.number().int().positive(),
  weightKg: z.number().min(0),
  actualReps: z.number().int().min(0),
  distanceMeters: z.number().min(0).optional(),
  rir: z.number().min(0).max(10).nullable(),
  completed: z.boolean(),
  e1rmKg: z.number().min(0).optional(),
  isWarmup: z.boolean().optional(),
});

export const WeightExerciseLogSchema = z.object({
  exerciseId: z.string(),
  exerciseName: z.string(),
  role: SetRoleSchema,
  liftKey: LiftKeySchema.optional(),
  muscleGroup: z.string().trim().min(1).max(48).optional(),
  note: z.string().max(400).optional(),
  usedAlternative: z.boolean(),
  alternativeName: z.string().optional(),
  sets: z.array(CompletedSetLogSchema),
});

export const WeightSessionLogSchema = z.object({
  id: z.string(),
  dateISO: IsoDateSchema,
  dayKey: DayKeySchema,
  templateId: z.string().optional(),
  cycleWeek: CycleWeekSchema,
  title: z.string(),
  sessionKind: WorkoutLogSessionKindSchema.optional(),
  durationMinutes: z.number().min(0).optional(),
  note: z.string().optional(),
  updatedAt: IsoTimestampSchema.optional(),
  exercises: z.array(WeightExerciseLogSchema),
}) satisfies z.ZodType<WeightSessionLog>;

export const F45SessionLogSchema = z.object({
  id: z.string(),
  dateISO: IsoDateSchema,
  dayKey: DayKeySchema,
  classTitle: z.string(),
  rpe: z.number().min(1).max(10),
  lowerBodyImpact: LowerBodyImpactSchema,
  durationMinutes: z.number().min(0).optional(),
  note: z.string().optional(),
  hiitFormat: z.enum(['emom', 'amrap', 'tabata', 'interval']).optional(),
  moves: z.array(z.string()).optional(),
}) satisfies z.ZodType<F45SessionLog>;

const HiitPlanMoveSchema = z.object({
  moveId: z.string(),
  name: z.string(),
  equipment: z.enum(['dumbbell', 'barbell', 'bodyweight']),
  target: z.string(),
});

export const HiitPlanSchema = z.object({
  format: z.enum(['emom', 'amrap', 'tabata', 'interval']),
  minutes: z.union([z.literal(20), z.literal(30), z.literal(40)]),
  equipment: z.array(z.enum(['dumbbell', 'barbell', 'bodyweight'])),
  title: z.string(),
  totalMinutes: z.number().min(0),
  blocks: z.array(
    z.object({
      title: z.string(),
      detail: z.string(),
      moves: z.array(HiitPlanMoveSchema),
    }),
  ),
  reasons: z.array(z.string()),
  lowerBodyImpact: LowerBodyImpactSchema,
  moveNames: z.array(z.string()),
}) satisfies z.ZodType<HiitPlan>;

export const RecoveryCheckLogSchema = z.object({
  id: z.string(),
  dateISO: IsoDateSchema,
  dayKey: DayKeySchema,
  checkedItemIds: z.array(z.string()),
  note: z.string().optional(),
}) satisfies z.ZodType<RecoveryCheckLog>;

export const PtBodyPartSchema = z.enum([
  'back',
  'shoulders',
  'chest',
  'arms',
  'legs',
  'core',
]) satisfies z.ZodType<PtBodyPart>;

export const PtSessionLogSchema = z.object({
  id: z.string(),
  dateISO: IsoDateSchema,
  dayKey: DayKeySchema,
  parts: z.array(PtBodyPartSchema),
  note: z.string().optional(),
}) satisfies z.ZodType<PtSessionLog>;

export const SlotKindSchema = z.enum([
  'lift',
  'pt',
  'hiit',
  'rest',
]) satisfies z.ZodType<SlotKind>;

export const WeekLayoutSchema = z.object({
  mon: SlotKindSchema,
  tue: SlotKindSchema,
  wed: SlotKindSchema,
  thu: SlotKindSchema,
  fri: SlotKindSchema,
  sat: SlotKindSchema,
  sun: SlotKindSchema,
}) satisfies z.ZodType<WeekLayout>;

export const CustomMealSchema = z.object({
  name: z.string().trim().min(1).max(CUSTOM_MEAL_NAME_MAX),
  kcal: z.number().finite().min(0).max(CUSTOM_MEAL_LIMITS.kcal),
  proteinG: z.number().finite().min(0).max(CUSTOM_MEAL_LIMITS.proteinG),
  fatG: z.number().finite().min(0).max(CUSTOM_MEAL_LIMITS.fatG),
  carbG: z.number().finite().min(0).max(CUSTOM_MEAL_LIMITS.carbG),
}) satisfies z.ZodType<CustomMeal>;

export const DietMealStateSchema = z.object({
  done: z.boolean(),
  picks: z.record(z.string(), z.string()),
  // Added after the diet tab shipped; older saved meals have none.
  custom: CustomMealSchema.optional(),
});

export const DietDayLogSchema = z.object({
  dateISO: IsoDateSchema,
  planId: z.string(),
  meals: z.record(z.string(), DietMealStateSchema),
});

export const DietCycleConfigSchema = z.object({
  startDateISO: IsoDateSchema,
  weekOverride: z.union([z.literal(1), z.literal(2)]).nullable(),
}) satisfies z.ZodType<DietCycleConfig>;

export const AppSettingsSchema = z.object({
  soundEnabled: z.boolean(),
  vibrationEnabled: z.boolean(),
  preferAlternatives: z.record(z.string(), z.boolean()),
  weightUnit: z.enum(['kg', 'lb']).optional(),
  autoMacroCalc: z.boolean().optional(),
  autoCoachReplanNotice: z.boolean().optional(),
});

export const ActiveSetDraftSchema = z.object({
  setNumber: z.number().int().positive(),
  weightKg: z.number().min(0),
  reps: z.number().int().min(0),
  distanceMeters: z.number().min(0).optional(),
  rir: z.number().min(0).max(10).nullable(),
  completed: z.boolean(),
  skipped: z.boolean(),
  e1rmKg: z.number().min(0).optional(),
});

export const ActiveExerciseStateSchema = z.object({
  exerciseId: z.string(),
  activeName: z.string(),
  usedAlternative: z.boolean(),
  role: SetRoleSchema,
  liftKey: LiftKeySchema.optional(),
  pairedTopExerciseId: z.string().optional(),
  backoffRatio: z.number().gt(0).lte(1).optional(),
  activeEquipment: EquipmentTypeSchema,
  activeUnit: ExerciseUnitSchema,
  repsMin: z.number().int().min(1),
  repsMax: z.number().int().min(1),
  targetRirMin: z.number().min(0).max(10),
  targetRirMax: z.number().min(0).max(10),
  skipRir: z.boolean(),
  restSeconds: z.number().int().min(0),
  progressionBadge: z.string(),
  progressionReason: z.string(),
  lastSessionSummary: z.string().nullable(),
  sets: z.array(ActiveSetDraftSchema).min(1),
});

export const SessionPointerSchema = z.object({
  exerciseIndex: z.number().int().min(0),
  setIndex: z.number().int().min(0),
});

export const RestTimerStateSchema = z.object({
  targetEndTimeMs: z.number().min(0).nullable(),
  totalSeconds: z.number().int().min(0),
  nextSetPreview: z.string().nullable(),
});

export const ActiveWorkoutSessionSchema = z
  .object({
    id: z.string(),
    dayKey: DayKeySchema,
    templateId: z.string().optional(),
    dateISO: IsoDateSchema,
    title: z.string(),
    startedAtMs: z.number(),
    cycleWeek: CycleWeekSchema,
    cnsTrimApplied: z.boolean(),
    exercises: z.array(ActiveExerciseStateSchema).min(1),
    checkedWarmupSteps: z.record(z.string(), z.array(z.number().int().positive())),
    currentPointer: SessionPointerSchema,
    awaitingRirForPointer: SessionPointerSchema.nullable(),
    restTimer: RestTimerStateSchema,
  })
  .superRefine((session, ctx) => {
    const checkPointer = (
      ptr: { exerciseIndex: number; setIndex: number },
      fieldName: 'currentPointer' | 'awaitingRirForPointer',
    ) => {
      const ex = session.exercises[ptr.exerciseIndex];
      if (!ex) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [fieldName, 'exerciseIndex'],
          message: '종목 인덱스가 유효하지 않아요',
        });
        return;
      }
      if (!ex.sets[ptr.setIndex]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [fieldName, 'setIndex'],
          message: '세트 인덱스가 유효하지 않아요',
        });
      }
    };

    checkPointer(session.currentPointer, 'currentPointer');
    if (session.awaitingRirForPointer) {
      checkPointer(session.awaitingRirForPointer, 'awaitingRirForPointer');
    }
  });

export const LastCompletedSummarySchema = z.object({
  sessionId: z.string(),
  dateISO: IsoDateSchema,
  dayKey: DayKeySchema,
  title: z.string(),
  tonnageKg: z.number().min(0),
  completedSetCount: z.number().int().min(0),
  durationMinutes: z.number().int().min(0),
  newPrLabels: z.array(z.string()),
  updatedOneRm: OneRmMapSchema,
  sbdTotalKg: z.number().min(0),
});

function createSafeKeyedRecordSchema<
  KeySchema extends z.ZodType<string>,
  ValSchema extends z.ZodTypeAny,
>(
  keySchema: KeySchema,
  valSchema: ValSchema,
  fieldLabel: string,
  checkEntry: (
    key: string,
    value: z.infer<ValSchema>,
    ctx: z.RefinementCtx,
  ) => void,
) {
  return z
    .custom<Record<string, unknown>>(
      (raw) => raw !== null && typeof raw === 'object' && !Array.isArray(raw),
      { message: `${fieldLabel} must be a plain object` },
    )
    .superRefine((raw, ctx) => {
      const protoPaths = findPrototypePollutionPaths(raw, fieldLabel);
      for (const path of protoPaths) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Forbidden prototype key at ${path}`,
        });
      }
      for (const key of Object.getOwnPropertyNames(raw)) {
        if (isForbiddenPrototypeKey(key)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `Forbidden prototype key "${key}"`,
          });
        }
      }
    })
    .pipe(z.record(keySchema, valSchema))
    .superRefine((record, ctx) => {
      for (const [key, value] of Object.entries(record)) {
        checkEntry(key, value, ctx);
      }
    });
}

const A2UISurfacesMapSchema = createSafeKeyedRecordSchema(
  A2UISurfaceIdSchema,
  A2UISurfaceSchema,
  'a2uiSurfaces',
  (key, surface, ctx) => {
    if (surface.surfaceId !== key) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key, 'surfaceId'],
        message: `Surface key "${key}" must match surfaceId "${surface.surfaceId}"`,
      });
    }
  },
);

const A2UISurfaceHistoryMapSchema = createSafeKeyedRecordSchema(
  A2UISurfaceIdSchema,
  z.array(A2UISurfaceSchema).max(5),
  'a2uiSurfaceHistory',
  (key, history, ctx) => {
    for (let i = 0; i < history.length; i += 1) {
      const surface = history[i]!;
      if (surface.surfaceId !== key) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key, i, 'surfaceId'],
          message: `History key "${key}" must match surfaceId "${surface.surfaceId}"`,
        });
      }
    }
  },
);

const DynamicFormSchemasMapSchema = createSafeKeyedRecordSchema(
  DynamicFormSchemaIdSchema,
  DynamicFormSchemaDefSchema,
  'dynamicFormSchemas',
  (key, schema, ctx) => {
    if (schema.schemaId !== key) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key, 'schemaId'],
        message: `Schema key "${key}" must match schemaId "${schema.schemaId}"`,
      });
    }
  },
);

export const AppliedProposalKindSchema = z.enum([
  'workout_plan',
  'workout_log_completion',
  'meal_timeline',
  'diet_profile',
  'cycle_direction',
  'a2ui_surface',
  'dynamic_form_schema',
]);

export type AppliedProposalKind = z.infer<typeof AppliedProposalKindSchema>;

const AppliedProposalIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine((value) => !isForbiddenPrototypeKey(value), 'Forbidden prototype key');

export const AppliedProposalRecordSchema = z.object({
  proposalId: AppliedProposalIdSchema,
  kind: AppliedProposalKindSchema,
  entityKey: z.string().trim().min(1).max(128),
  appliedAt: IsoTimestampSchema,
  appliedRevision: z.number().int().min(1).optional(),
  appliedUpdatedAt: IsoTimestampSchema.optional(),
  appliedCycleId: z.string().trim().min(1).max(128).optional(),
  appliedSessionId: z.string().trim().min(1).max(128).optional(),
  previousWeightLogs: z.array(WeightSessionLogSchema).max(10).optional(),
  linkedProposalId: AppliedProposalIdSchema.optional(),
});

export type AppliedProposalRecord = z.infer<typeof AppliedProposalRecordSchema>;

const AppliedProposalsMapSchema = createSafeKeyedRecordSchema(
  AppliedProposalIdSchema,
  AppliedProposalRecordSchema,
  'appliedProposals',
  (key, record, ctx) => {
    if (record.proposalId !== key) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key, 'proposalId'],
        message: `Applied proposal key "${key}" must match proposalId "${record.proposalId}"`,
      });
    }
  },
);

export const PersistedAppStateSchema = z.object({
  schemaVersion: z.literal(1),
  isDemoMode: z.boolean(),
  currentCycleWeek: CycleWeekSchema,
  selectedDayOverride: DayKeySchema.nullable(),
  pendingCnsTrimForDay: DayKeySchema.nullable(),
  userProfile: UserProfileSchema,
  weightLogs: z.array(WeightSessionLogSchema),
  f45Logs: z.array(F45SessionLogSchema),
  recoveryLogs: z.array(RecoveryCheckLogSchema),
  activeSession: ActiveWorkoutSessionSchema.nullable(),
  lastCompletedSummary: LastCompletedSummarySchema.nullable(),
  settings: AppSettingsSchema,
  // Added after the first release. Older saved data and backups lack these,
  // so each has a default and schemaVersion stays 1.
  programId: z.string().default(DEFAULT_PROGRAM_ID),
  customDefaultWeeks: z.record(z.string(), WeekLayoutSchema).default({}),
  weekLayoutOverrides: z.record(IsoDateSchema, WeekLayoutSchema).default({}),
  liftChoices: z.record(IsoDateSchema, z.string()).default({}),
  ptLogs: z.array(PtSessionLogSchema).default([]),
  dietLogs: z.array(DietDayLogSchema).default([]),
  dietCycle: DietCycleConfigSchema.default(DEFAULT_DIET_CYCLE_CONFIG),
  hiitPlans: z.record(IsoDateSchema, HiitPlanSchema).default({}),
  aiPlan: AiPlanSchema.nullable().default(null),
  aiCoachReport: AiCoachReportSchema.nullable().default(null),
  coachRequests: z.array(CoachRequestSchema).default([]),
  dismissedAiPlanRevisions: z.array(z.string()).default([]),
  syncMeta: SyncMetaSchema.default(DEFAULT_SYNC_META),
  trainingGoal: TrainingGoalProfileSchema.default(DEFAULT_TRAINING_GOAL_PROFILE),
  bodyCheckInLogs: z.record(IsoDateSchema, DailyBodyCheckInLogSchema).default({}),
  activeCycle: ActiveMesocycleSchema.nullable().default(null),
  cycleHistory: z.array(MesocycleHistoryEntrySchema).default([]),
  dismissedCycleProposalIds: z.array(z.string()).default([]),
  // v3 state slice: defaults keep v1/v2 saved data and backups 100% compatible.
  chatMessages: z.array(ChatMessageSchema).default([]),
  coachMemories: z.array(CoachMemoryItemSchema).default([]),
  chatSessionSummary: ChatSessionSummarySchema.nullable().default(null),
  dailyWorkoutPlans: z.record(IsoDateSchema, DailyWorkoutPlanSchema).default({}),
  dailyMealTimelines: z
    .record(IsoDateSchema, DailyMealTimelineSchema)
    .default({}),
  dietProfile: DietProfileSchema.nullable().default(null),
  a2uiSurfaces: A2UISurfacesMapSchema.default({}),
  a2uiSurfaceHistory: A2UISurfaceHistoryMapSchema.default({}),
  hiddenA2uiSurfaceIds: z.array(A2UISurfaceIdSchema).default([]),
  dynamicFormSchemas: DynamicFormSchemasMapSchema.default({}),
  dynamicRecords: z.array(DynamicRecordSchema).default([]),
  appliedProposals: AppliedProposalsMapSchema.default({}),
});

export {
  BodyCheckInDataSchema,
  DEFAULT_TRAINING_GOAL_PROFILE,
  DailyBodyCheckInLogSchema,
  FunctionalCheckDataSchema,
  JointPainAreaSchema,
  JointPainEntrySchema,
  ReadinessDataSchema,
  TrainingGoalProfileSchema,
} from '../domain/body-metrics';
export type {
  BodyCheckInData,
  DailyBodyCheckInLog,
  FunctionalCheckData,
  JointPainArea,
  JointPainEntry,
  ReadinessData,
  TrainingGoalProfile,
} from '../domain/body-metrics';

export {
  ActiveMesocycleSchema,
  AiCycleAlternativeSchema,
  AiCycleProposalSchema,
  AiCycleWeeklyAdjustmentsSchema,
  CYCLE_PHASE_META,
  CYCLE_PHASE_ORDER,
  CyclePhaseIdSchema,
  MesocycleHistoryEntrySchema,
  MesocycleStartedBySchema,
} from '../domain/mesocycle';
export type {
  ActiveMesocycle,
  AiCycleAlternative,
  AiCycleProposal,
  AiCycleWeeklyAdjustments,
  CyclePhaseDefinition,
  CyclePhaseId,
  MesocycleHistoryEntry,
  MesocycleProgress,
  MesocycleStartedBy,
} from '../domain/mesocycle';

export {
  AiCoachReportSchema,
  AiCoachRequestReplySchema,
  AiCoachSectionsSchema,
  COACH_CONDITION_TAGS,
  CoachRequestSchema,
} from '../domain/ai-coach';
export type {
  AiCoachReport,
  AiCoachRequestReply,
  AiCoachSections,
  CoachConditionTag,
  CoachRequest,
} from '../domain/ai-coach';
export {
  AiExerciseOverrideSchema,
  AiPlanSchema,
  AiSessionOverrideSchema,
  DEFAULT_SYNC_META,
  SyncMetaSchema,
} from '../domain/ai-plan';
export type {
  AiExerciseOverride,
  AiPlan,
  AiPlanFetchStatus,
  AiSessionOverride,
  SyncMeta,
} from '../domain/ai-plan';

export {
  A2UI_ACTION_TYPES,
  A2UI_COMPONENT_TYPES,
  A2UI_MAX_DEPTH,
  A2UI_MAX_NODES,
  A2UI_SURFACE_IDS,
  A2UIActionTypeSchema,
  A2UIComponentTypeSchema,
  A2UINodeSchema,
  A2UISurfaceIdSchema,
  A2UISurfaceSchema,
  AiActivityStepSchema,
  ChatMessageSchema,
  ChatProposalSchema,
  ChatSessionSummarySchema,
  CoachMemoryCategorySchema,
  CoachMemoryItemSchema,
  DailyMealTimelineSchema,
  DailyWorkoutExerciseSchema,
  DailyWorkoutPlanSchema,
  WorkoutLogCompletionSchema,
  WorkoutLogMergeModeSchema,
  WorkoutLogSessionKindSchema,
  DietProfileSchema,
  DynamicFormFieldSchema,
  DynamicFormSchemaDefSchema,
  DynamicRecordSchema,
  MealSlotItemSchema,
  MealSlotSchema,
} from '@liftlog/sync-protocol';
export type {
  A2UIActionType,
  A2UIComponentType,
  A2UICreatedBy,
  A2UINode,
  A2UISurface,
  A2UISurfaceId,
  AiActivityStep,
  AiActivityStepKind,
  AiActivityStepStatus,
  ChatMessage,
  ChatMessageStatus,
  ChatProposal,
  ChatSessionSummary,
  CoachMemoryCategory,
  CoachMemoryItem,
  DailyMealTimeline,
  DailyWorkoutExercise,
  DailyWorkoutPlan,
  WorkoutLogCompletion,
  WorkoutLogCompletionExercise,
  WorkoutLogCompletionSet,
  WorkoutLogMergeMode,
  WorkoutLogSessionKind,
  DietProfile,
  DynamicFieldOption,
  DynamicFieldSafetyTag,
  DynamicFieldType,
  DynamicFieldValue,
  DynamicFormField,
  DynamicFormSchemaDef,
  DynamicRecord,
  MealSlot,
  MealSlotItem,
  MealSlotStatus,
} from '@liftlog/sync-protocol';

export type AppSettings = z.infer<typeof AppSettingsSchema>;
export type ActiveSetDraft = z.infer<typeof ActiveSetDraftSchema>;
export type ActiveExerciseState = z.infer<typeof ActiveExerciseStateSchema>;
export type SessionPointer = z.infer<typeof SessionPointerSchema>;
export type RestTimerState = z.infer<typeof RestTimerStateSchema>;
export type ActiveWorkoutSession = z.infer<typeof ActiveWorkoutSessionSchema>;
export type LastCompletedSummary = z.infer<typeof LastCompletedSummarySchema>;
export type PersistedAppState = z.infer<typeof PersistedAppStateSchema>;
