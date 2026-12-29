import { z } from 'zod';
import {
  AiCycleProposalSchema,
  AiDayKeySchema,
  CyclePhaseIdSchema,
  IsoDateSchema,
} from './ai-schemas';
import { IsoTimestampSchema } from './schemas';
import { findSecretIssuesInPayload } from './secrets';

export const FORBIDDEN_PROTOTYPE_KEYS = new Set<string>([
  '__proto__',
  'constructor',
  'prototype',
]);

export function isForbiddenPrototypeKey(key: string): boolean {
  return FORBIDDEN_PROTOTYPE_KEYS.has(key);
}

export function findPrototypePollutionPaths(
  input: unknown,
  rootPath: string = 'value',
): string[] {
  const found: string[] = [];
  const seen = new WeakSet<object>();

  function visit(node: unknown, path: string, depth: number): void {
    if (node === null || typeof node !== 'object' || depth > 32) {
      return;
    }
    if (seen.has(node)) {
      return;
    }
    seen.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        visit(node[i], `${path}[${i}]`, depth + 1);
      }
      return;
    }

    const record = node as Record<string, unknown>;
    for (const key of Object.getOwnPropertyNames(record)) {
      const nextPath = `${path}.${key}`;
      if (isForbiddenPrototypeKey(key)) {
        found.push(nextPath);
      } else {
        visit(record[key], nextPath, depth + 1);
      }
    }
  }

  visit(input, rootPath, 0);
  return found;
}

export const DYNAMIC_FORM_SCHEMA_ID_REGEX = /^[a-z][a-z0-9_-]{1,63}$/;
export const DYNAMIC_FORM_FIELD_KEY_REGEX = /^[a-z][a-zA-Z0-9_]{0,47}$/;
export const TIME_HHMM_REGEX = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export const A2UI_SURFACE_IDS = [
  'today_top',
  'checkin_form',
  'meal_timeline_top',
  'meal_adjust',
  'workout_feedback',
  'dashboard_widgets',
  'coach_inline',
] as const;

export type A2UISurfaceId = (typeof A2UI_SURFACE_IDS)[number];
export const A2UISurfaceIdSchema = z.enum(A2UI_SURFACE_IDS);

export const A2UI_CREATED_BY = ['system', 'ai', 'user'] as const;
export type A2UICreatedBy = (typeof A2UI_CREATED_BY)[number];
export const A2UICreatedBySchema = z.enum(A2UI_CREATED_BY);

export const DYNAMIC_FIELD_TYPES = [
  'number',
  'nrs_0_10',
  'enum',
  'multi_enum',
  'boolean',
  'text',
  'time',
] as const;

export type DynamicFieldType = (typeof DYNAMIC_FIELD_TYPES)[number];
export const DynamicFieldTypeSchema = z.enum(DYNAMIC_FIELD_TYPES);

export const DYNAMIC_FIELD_SAFETY_TAGS = [
  'joint_pain',
  'fatigue',
  'sleep',
  'general',
] as const;

export type DynamicFieldSafetyTag = (typeof DYNAMIC_FIELD_SAFETY_TAGS)[number];
export const DynamicFieldSafetyTagSchema = z.enum(DYNAMIC_FIELD_SAFETY_TAGS);

export const DYNAMIC_FORM_MAX_FIELDS = 20;

export const DynamicFormSchemaIdSchema = z
  .string()
  .regex(
    DYNAMIC_FORM_SCHEMA_ID_REGEX,
    'schemaId must match /^[a-z][a-z0-9_-]{1,63}$/',
  )
  .refine(
    (value) => !isForbiddenPrototypeKey(value),
    'Forbidden prototype key',
  );

export const DynamicFormFieldKeySchema = z
  .string()
  .regex(
    DYNAMIC_FORM_FIELD_KEY_REGEX,
    'Field key must match /^[a-z][a-zA-Z0-9_]{0,47}$/',
  )
  .refine(
    (value) => !isForbiddenPrototypeKey(value) && value !== '_form',
    'Forbidden prototype or reserved field key',
  )
  .refine(
    (value) => findSecretIssuesInPayload({ [value]: '' }, 'fieldKey').length === 0,
    'Forbidden secret key name',
  );

export const DynamicFieldValueSchema = z.union([
  z.number().finite(),
  z.string().max(1000),
  z.boolean(),
  z.array(z.string().max(120)).max(32),
]);

export type DynamicFieldValue = z.infer<typeof DynamicFieldValueSchema>;

export const DynamicFieldOptionSchema = z.object({
  value: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(80),
});

export type DynamicFieldOption = z.infer<typeof DynamicFieldOptionSchema>;

export const DynamicFormFieldSchema = z
  .object({
    key: DynamicFormFieldKeySchema,
    label: z.string().trim().min(1).max(80),
    type: DynamicFieldTypeSchema,
    unit: z.string().trim().min(1).max(24).optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    step: z.number().finite().positive().optional(),
    required: z.boolean().optional(),
    options: z.array(DynamicFieldOptionSchema).max(24).optional(),
    placeholder: z.string().max(120).optional(),
    defaultValue: DynamicFieldValueSchema.optional(),
    safetyTag: DynamicFieldSafetyTagSchema.optional(),
    bodyRegion: z.string().trim().min(1).max(64).optional(),
  })
  .superRefine((field, ctx) => {
    if (
      field.min !== undefined &&
      field.max !== undefined &&
      field.min > field.max
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['min'],
        message: 'min cannot exceed max',
      });
    }
    if (
      (field.type === 'enum' || field.type === 'multi_enum') &&
      (!field.options || field.options.length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['options'],
        message: 'enum and multi_enum fields require at least one option',
      });
    }
  });

export type DynamicFormField = z.infer<typeof DynamicFormFieldSchema>;

export const DynamicFormSchemaDefSchema = z
  .object({
    schemaId: DynamicFormSchemaIdSchema,
    version: z.number().int().min(1),
    title: z.string().trim().min(1).max(120),
    description: z.string().max(400).optional(),
    targetSurfaceId: A2UISurfaceIdSchema,
    createdBy: A2UICreatedBySchema,
    createdAt: IsoTimestampSchema,
    updatedAt: IsoTimestampSchema,
    archived: z.boolean().optional(),
    fields: z.array(DynamicFormFieldSchema).min(1).max(DYNAMIC_FORM_MAX_FIELDS),
  })
  .superRefine((schema, ctx) => {
    const seenKeys = new Set<string>();
    for (let i = 0; i < schema.fields.length; i += 1) {
      const field = schema.fields[i]!;
      if (seenKeys.has(field.key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fields', i, 'key'],
          message: `Duplicate field key "${field.key}"`,
        });
      }
      seenKeys.add(field.key);
    }

    const secretIssues = findSecretIssuesInPayload(schema, 'schema');
    for (const issue of secretIssues) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${issue.path}: ${issue.reason}`,
      });
    }
  });

export type DynamicFormSchemaDef = z.infer<typeof DynamicFormSchemaDefSchema>;

export const DynamicRecordValuesSchema = z
  .custom<Record<string, unknown>>(
    (raw) => raw !== null && typeof raw === 'object' && !Array.isArray(raw),
    { message: 'values must be a plain object' },
  )
  .superRefine((raw, ctx) => {
    const protoPaths = findPrototypePollutionPaths(raw, 'values');
    for (const path of protoPaths) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Forbidden prototype pollution key at ${path}`,
      });
    }

    const secretIssues = findSecretIssuesInPayload(raw, 'values');
    for (const issue of secretIssues) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${issue.path}: ${issue.reason}`,
      });
    }
  })
  .pipe(z.record(DynamicFormFieldKeySchema, DynamicFieldValueSchema));

export const DynamicRecordSchema = z
  .object({
    recordId: z.string().trim().min(1).max(128).optional(),
    schemaId: DynamicFormSchemaIdSchema,
    schemaVersion: z.number().int().min(1),
    dateISO: IsoDateSchema,
    recordedAt: IsoTimestampSchema,
    values: DynamicRecordValuesSchema,
    note: z.string().max(500).optional(),
  })
  .superRefine((record, ctx) => {
    const secretIssues = findSecretIssuesInPayload(record, 'record');
    for (const issue of secretIssues) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${issue.path}: ${issue.reason}`,
      });
    }
  });

export type DynamicRecord = z.infer<typeof DynamicRecordSchema>;

export const A2UI_COMPONENT_TYPES = [
  // Layout (4)
  'SectionCard',
  'Stack',
  'Grid2Col',
  'Collapsible',
  // Display (6)
  'HeroMetric',
  'MacroGauge',
  'BadgeChip',
  'StatusBanner',
  'LineSparkline',
  'NoteText',
  // Inputs (6)
  'NumberStepper',
  'NrsScale',
  'SegmentedChoice',
  'ChipMultiSelect',
  'ToggleSwitch',
  'TextAreaField',
  // Actions (2)
  'SubmitFormButton',
  'IntentActionButton',
] as const;

export type A2UIComponentType = (typeof A2UI_COMPONENT_TYPES)[number];
export const A2UIComponentTypeSchema = z.enum(A2UI_COMPONENT_TYPES);

export const A2UI_ACTION_TYPES = [
  'save_dynamic_record',
  'apply_workout_plan',
  'apply_meal_timeline',
  'apply_diet_profile',
  'apply_cycle_proposal',
  'send_chat_intent',
  'dismiss_surface',
] as const;

export type A2UIActionType = (typeof A2UI_ACTION_TYPES)[number];
export const A2UIActionTypeSchema = z.enum(A2UI_ACTION_TYPES);

export const A2UI_MAX_DEPTH = 4;
export const A2UI_MAX_NODES = 40;

const A2UI_ACTION_SET = new Set<string>(A2UI_ACTION_TYPES);
const A2UI_INPUT_COMPONENT_SET = new Set<A2UIComponentType>([
  'NumberStepper',
  'NrsScale',
  'SegmentedChoice',
  'ChipMultiSelect',
  'ToggleSwitch',
  'TextAreaField',
]);

const A2UINodeIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine(
    (value) => !isForbiddenPrototypeKey(value) && value !== '_form',
    'Forbidden prototype or reserved node id',
  );

const SafePropsRecordSchema = z
  .custom<Record<string, unknown> | undefined>(
    (raw) =>
      raw === undefined ||
      (raw !== null && typeof raw === 'object' && !Array.isArray(raw)),
    { message: 'props must be an object' },
  )
  .superRefine((raw, ctx) => {
    if (raw === undefined) return;

    const protoPaths = findPrototypePollutionPaths(raw, 'props');
    for (const path of protoPaths) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Forbidden prototype pollution key at ${path}`,
      });
    }

    const secretIssues = findSecretIssuesInPayload(raw, 'props');
    for (const issue of secretIssues) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${issue.path}: ${issue.reason}`,
      });
    }
  })
  .pipe(z.record(z.string(), z.unknown()).optional());

export interface A2UINode {
  id: string;
  type: A2UIComponentType;
  props?: Record<string, unknown>;
  children?: A2UINode[];
}

export const A2UINodeSchema: z.ZodType<A2UINode> = z.lazy(() =>
  z.object({
    id: A2UINodeIdSchema,
    type: A2UIComponentTypeSchema,
    props: SafePropsRecordSchema,
    children: z.array(A2UINodeSchema).optional(),
  }),
);

export const A2UISurfaceSchema = z
  .object({
    surfaceId: A2UISurfaceIdSchema,
    revision: z.number().int().min(1),
    title: z.string().trim().min(1).max(120).optional(),
    createdBy: A2UICreatedBySchema,
    updatedAt: IsoTimestampSchema,
    schemaId: DynamicFormSchemaIdSchema.optional(),
    nodes: z.array(A2UINodeSchema).min(1),
  })
  .superRefine((surface, ctx) => {
    let totalNodes = 0;
    let maxDepthObserved = 0;
    const seenIds = new Set<string>();

    function walk(nodes: readonly A2UINode[], depth: number, path: (string | number)[]): void {
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i]!;
        const nodePath = [...path, i];
        totalNodes += 1;
        if (depth > maxDepthObserved) {
          maxDepthObserved = depth;
        }

        if (seenIds.has(node.id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...nodePath, 'id'],
            message: `Duplicate A2UI node id "${node.id}"`,
          });
        }
        seenIds.add(node.id);

        if (A2UI_INPUT_COMPONENT_SET.has(node.type)) {
          const rawFieldKey = node.props?.fieldKey;
          if (rawFieldKey !== undefined) {
            const parsedFieldKey = DynamicFormFieldKeySchema.safeParse(rawFieldKey);
            if (!parsedFieldKey.success) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: [...nodePath, 'props', 'fieldKey'],
                message: 'Input node fieldKey must be a safe dynamic field key',
              });
            }
          } else {
            const parsedFallbackKey = DynamicFormFieldKeySchema.safeParse(node.id);
            if (!parsedFallbackKey.success) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: [...nodePath, 'id'],
                message: 'Input node without fieldKey must use a safe dynamic field key as id',
              });
            }
          }
        }

        if (node.type === 'IntentActionButton') {
          const action = node.props?.action;
          if (typeof action !== 'string' || !A2UI_ACTION_SET.has(action)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [...nodePath, 'props', 'action'],
              message: 'IntentActionButton requires a whitelisted action',
            });
          }
        }

        if (node.type === 'SubmitFormButton' && node.props?.action !== undefined) {
          const action = node.props.action;
          if (typeof action !== 'string' || !A2UI_ACTION_SET.has(action)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [...nodePath, 'props', 'action'],
              message: 'SubmitFormButton action must be whitelisted',
            });
          }
        }

        if (node.children && node.children.length > 0) {
          walk(node.children, depth + 1, [...nodePath, 'children']);
        }
      }
    }

    walk(surface.nodes, 1, ['nodes']);

    if (maxDepthObserved > A2UI_MAX_DEPTH) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['nodes'],
        message: `A2UI tree depth ${maxDepthObserved} exceeds maximum of ${A2UI_MAX_DEPTH}`,
      });
    }

    if (totalNodes > A2UI_MAX_NODES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['nodes'],
        message: `A2UI node count ${totalNodes} exceeds maximum of ${A2UI_MAX_NODES}`,
      });
    }

    const secretIssues = findSecretIssuesInPayload(surface, 'surface');
    for (const issue of secretIssues) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${issue.path}: ${issue.reason}`,
      });
    }
  });

export type A2UISurface = z.infer<typeof A2UISurfaceSchema>;

export const DailyWorkoutExerciseSchema = z.object({
  exerciseId: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(100),
  muscleGroup: z.string().trim().min(1).max(48),
  sets: z.number().int().min(1).max(12),
  repsRange: z.string().trim().min(1).max(32),
  targetRir: z.number().finite().min(0).max(10),
  suggestedWeightKg: z.number().finite().min(0).max(500).optional(),
  restSeconds: z.number().int().min(0).max(600),
  note: z.string().max(300).optional(),
  alternatives: z.array(z.string().trim().min(1).max(100)).max(8).default([]),
});

export type DailyWorkoutExercise = z.infer<typeof DailyWorkoutExerciseSchema>;

export const DailyWorkoutPlanSchema = z
  .object({
    dateISO: IsoDateSchema,
    revision: z.number().int().min(1),
    title: z.string().trim().min(1).max(120),
    focusSummary: z.string().trim().min(1).max(240),
    estimatedMinutes: z.number().int().min(5).max(240),
    cyclePhase: CyclePhaseIdSchema.optional(),
    safetyBadges: z.array(z.string().trim().min(1).max(64)).max(12).default([]),
    generatedBy: z.enum(['ai', 'user']),
    generatedAt: IsoTimestampSchema,
    reason: z.string().trim().min(1).max(400),
    exercises: z.array(DailyWorkoutExerciseSchema).max(20),
  })
  .superRefine((plan, ctx) => {
    const secretIssues = findSecretIssuesInPayload(plan, 'workoutPlan');
    for (const issue of secretIssues) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${issue.path}: ${issue.reason}`,
      });
    }
  });

export type DailyWorkoutPlan = z.infer<typeof DailyWorkoutPlanSchema>;

export const MealSlotItemSchema = z.object({
  name: z.string().trim().min(1).max(100),
  amountText: z.string().trim().min(1).max(64),
  calories: z.number().finite().min(0).max(5000),
  carbsG: z.number().finite().min(0).max(1000),
  proteinG: z.number().finite().min(0).max(500),
  fatG: z.number().finite().min(0).max(500),
});

export type MealSlotItem = z.infer<typeof MealSlotItemSchema>;

export const MealSlotStatusSchema = z.enum([
  'upcoming',
  'completed',
  'skipped',
  'adjusted',
]);

export type MealSlotStatus = z.infer<typeof MealSlotStatusSchema>;

export const MealSlotSchema = z.object({
  slotId: z.string().trim().min(1).max(64),
  timeHHMM: z
    .string()
    .regex(TIME_HHMM_REGEX, 'Expected HH:MM 24-hour time format'),
  label: z.string().trim().min(1).max(80),
  items: z.array(MealSlotItemSchema).max(20),
  status: MealSlotStatusSchema,
  adjustedBy: z.enum(['manual', 'ai']).optional(),
  note: z.string().max(300).optional(),
});

export type MealSlot = z.infer<typeof MealSlotSchema>;

export const DailyMealTimelineSchema = z
  .object({
    dateISO: IsoDateSchema,
    revision: z.number().int().min(1),
    targetCalories: z.number().finite().min(0).max(12000),
    targetCarbsG: z.number().finite().min(0).max(2000),
    targetProteinG: z.number().finite().min(0).max(1000),
    targetFatG: z.number().finite().min(0).max(1000),
    slots: z.array(MealSlotSchema).max(12),
    updatedAt: IsoTimestampSchema,
    reason: z.string().max(400).optional(),
  })
  .superRefine((timeline, ctx) => {
    const secretIssues = findSecretIssuesInPayload(timeline, 'mealTimeline');
    for (const issue of secretIssues) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${issue.path}: ${issue.reason}`,
      });
    }
  });

export type DailyMealTimeline = z.infer<typeof DailyMealTimelineSchema>;

export const DietProfileSchema = z
  .object({
    goalSummary: z.string().trim().min(1).max(240),
    dailyCalories: z.number().finite().min(0).max(12000),
    carbsG: z.number().finite().min(0).max(2000),
    proteinG: z.number().finite().min(0).max(1000),
    fatG: z.number().finite().min(0).max(1000),
    preferredFoods: z.array(z.string().trim().min(1).max(80)).max(40).default([]),
    avoidedFoods: z.array(z.string().trim().min(1).max(80)).max(40).default([]),
    mealTimes: z
      .array(
        z
          .string()
          .regex(TIME_HHMM_REGEX, 'Expected HH:MM 24-hour time format'),
      )
      .max(12)
      .default([]),
    notes: z.string().max(600).optional(),
    updatedAt: IsoTimestampSchema,
  })
  .superRefine((profile, ctx) => {
    const secretIssues = findSecretIssuesInPayload(profile, 'dietProfile');
    for (const issue of secretIssues) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${issue.path}: ${issue.reason}`,
      });
    }
  });

export type DietProfile = z.infer<typeof DietProfileSchema>;

function createSafeObjectPrecheck(rootPath: string) {
  return z
    .custom<Record<string, unknown>>(
      (raw) => raw !== null && typeof raw === 'object' && !Array.isArray(raw),
      { message: `${rootPath} must be a plain object` },
    )
    .superRefine((raw, ctx) => {
      const protoPaths = findPrototypePollutionPaths(raw, rootPath);
      for (const path of protoPaths) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Forbidden prototype pollution key at ${path}`,
        });
      }
      const secretIssues = findSecretIssuesInPayload(raw, rootPath);
      for (const issue of secretIssues) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${issue.path}: ${issue.reason}`,
        });
      }
    });
}

export const WORKOUT_LOG_SESSION_KINDS = [
  'pt',
  'ai_dynamic',
  'manual',
] as const;

export type WorkoutLogSessionKind = (typeof WORKOUT_LOG_SESSION_KINDS)[number];
export const WorkoutLogSessionKindSchema = z.enum(WORKOUT_LOG_SESSION_KINDS);

export const WORKOUT_LOG_MERGE_MODES = ['replace', 'append'] as const;
export type WorkoutLogMergeMode = (typeof WORKOUT_LOG_MERGE_MODES)[number];
export const WorkoutLogMergeModeSchema = z.enum(WORKOUT_LOG_MERGE_MODES);

export const WORKOUT_EXERCISE_ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,79}$/;
export const WORKOUT_SESSION_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,127}$/;

const SafeProposalIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine((v) => !isForbiddenPrototypeKey(v), 'Forbidden prototype key')
  .refine(
    (v) => findSecretIssuesInPayload({ proposalId: v }, 'proposalId').length === 0,
    'Forbidden secret value in proposalId',
  );

const SafeProposalSummarySchema = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .refine(
    (v) => findSecretIssuesInPayload({ summary: v }, 'summary').length === 0,
    'Forbidden secret value in summary',
  );

export const WorkoutLogCompletionSetSchema = z
  .object({
    setNumber: z.number().int().min(1).max(30),
    weightKg: z.number().finite().min(0).max(1000),
    reps: z.number().int().min(1).max(200),
    rir: z.number().finite().min(0).max(10).optional(),
    isWarmup: z.boolean().optional(),
  })
  .strict();

export type WorkoutLogCompletionSet = z.infer<
  typeof WorkoutLogCompletionSetSchema
>;

export const WorkoutLogCompletionExerciseSchema = z
  .object({
    exerciseId: z
      .string()
      .trim()
      .regex(
        WORKOUT_EXERCISE_ID_REGEX,
        'exerciseId must match /^[a-z0-9][a-z0-9_-]{0,79}$/',
      )
      .refine((v) => !isForbiddenPrototypeKey(v), 'Forbidden prototype key'),
    name: z.string().trim().min(1).max(100),
    muscleGroup: z.string().trim().min(1).max(48),
    note: z.string().max(300).optional(),
    sets: z.array(WorkoutLogCompletionSetSchema).min(1).max(20),
  })
  .strict();

export type WorkoutLogCompletionExercise = z.infer<
  typeof WorkoutLogCompletionExerciseSchema
>;

export const WorkoutLogCompletionSchema = createSafeObjectPrecheck(
  'workoutLogCompletion',
).pipe(
  z
    .object({
      dateISO: IsoDateSchema,
      title: z.string().trim().min(1).max(120),
      sessionKind: WorkoutLogSessionKindSchema.default('pt'),
      mergeMode: WorkoutLogMergeModeSchema.default('replace'),
      durationMinutes: z.number().int().min(1).max(360).optional(),
      overallNotes: z.string().max(600).optional(),
      exercises: z.array(WorkoutLogCompletionExerciseSchema).min(1).max(20),
      updatedAt: IsoTimestampSchema,
    })
    .strict(),
);

export type WorkoutLogCompletion = z.infer<typeof WorkoutLogCompletionSchema>;

export const WorkoutSessionSyncSetSchema = z
  .object({
    setNumber: z.number().int().min(1).max(50),
    weightKg: z.number().finite().min(0).max(1000),
    actualReps: z.number().int().min(0).max(500),
    distanceMeters: z.number().finite().min(0).max(10000).optional(),
    rir: z.number().finite().min(0).max(10).nullable(),
    completed: z.boolean(),
    e1rmKg: z.number().finite().min(0).max(1000).optional(),
    isWarmup: z.boolean().optional(),
  })
  .strict();

export const WorkoutSessionSyncExerciseSchema = z
  .object({
    exerciseId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .refine((v) => !isForbiddenPrototypeKey(v), 'Forbidden prototype key'),
    exerciseName: z.string().trim().min(1).max(120),
    role: z.enum(['top', 'backoff', 'primer', 'accessory', 'carry']),
    liftKey: z.enum(['bench', 'squat', 'deadlift', 'ohp']).optional(),
    muscleGroup: z.string().trim().min(1).max(48).optional(),
    note: z.string().max(400).optional(),
    usedAlternative: z.boolean(),
    alternativeName: z.string().trim().min(1).max(120).optional(),
    sets: z.array(WorkoutSessionSyncSetSchema).min(1).max(30),
  })
  .strict();

export const WorkoutSessionSyncSchema = createSafeObjectPrecheck(
  'workoutSession',
).pipe(
  z
    .object({
      id: z
        .string()
        .trim()
        .regex(
          WORKOUT_SESSION_ID_REGEX,
          'Workout session id must match /^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,127}$/',
        )
        .refine((v) => !isForbiddenPrototypeKey(v), 'Forbidden prototype key'),
      dateISO: IsoDateSchema,
      dayKey: AiDayKeySchema,
      templateId: z.string().trim().min(1).max(128).optional(),
      cycleWeek: z.union([
        z.literal(1),
        z.literal(2),
        z.literal(3),
        z.literal(4),
        z.literal(5),
        z.literal(6),
      ]),
      title: z.string().trim().min(1).max(120),
      sessionKind: WorkoutLogSessionKindSchema.optional(),
      durationMinutes: z.number().finite().min(0).max(600).optional(),
      note: z.string().max(1000).optional(),
      updatedAt: IsoTimestampSchema.optional(),
      exercises: z.array(WorkoutSessionSyncExerciseSchema).min(1).max(30),
    })
    .strict(),
);

export type WorkoutSessionSync = z.infer<typeof WorkoutSessionSyncSchema>;

export const ChatProposalSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('workout_plan'),
    proposalId: z.string().trim().min(1).max(128),
    summary: z.string().trim().min(1).max(240),
    plan: DailyWorkoutPlanSchema,
  }),
  z.object({
    kind: z.literal('workout_log_completion'),
    proposalId: SafeProposalIdSchema,
    summary: SafeProposalSummarySchema,
    completion: WorkoutLogCompletionSchema,
  }),
  z.object({
    kind: z.literal('meal_timeline'),
    proposalId: z.string().trim().min(1).max(128),
    summary: z.string().trim().min(1).max(240),
    timeline: DailyMealTimelineSchema,
  }),
  z.object({
    kind: z.literal('diet_profile'),
    proposalId: z.string().trim().min(1).max(128),
    summary: z.string().trim().min(1).max(240),
    profile: DietProfileSchema,
  }),
  z.object({
    kind: z.literal('cycle_direction'),
    proposalId: z.string().trim().min(1).max(128),
    summary: z.string().trim().min(1).max(240),
    proposal: AiCycleProposalSchema,
  }),
  z.object({
    kind: z.literal('a2ui_surface'),
    proposalId: z.string().trim().min(1).max(128),
    summary: z.string().trim().min(1).max(240),
    surface: A2UISurfaceSchema,
  }),
  z.object({
    kind: z.literal('dynamic_form_schema'),
    proposalId: z.string().trim().min(1).max(128),
    summary: z.string().trim().min(1).max(240),
    schema: DynamicFormSchemaDefSchema,
  }),
]);

export type ChatProposal = z.infer<typeof ChatProposalSchema>;

export const AI_ACTIVITY_STEP_KINDS = [
  'context',
  'safety_gate',
  'thinking',
  'tool_call',
  'validation',
  'memory',
  'compaction',
  'sync',
] as const;

export type AiActivityStepKind = (typeof AI_ACTIVITY_STEP_KINDS)[number];
export const AiActivityStepKindSchema = z.enum(AI_ACTIVITY_STEP_KINDS);

export const AI_ACTIVITY_STEP_STATUSES = ['running', 'done', 'error'] as const;
export type AiActivityStepStatus = (typeof AI_ACTIVITY_STEP_STATUSES)[number];
export const AiActivityStepStatusSchema = z.enum(AI_ACTIVITY_STEP_STATUSES);

export const AiActivityStepSchema = createSafeObjectPrecheck('activityStep').pipe(
  z
    .object({
      stepId: z
        .string()
        .trim()
        .min(1)
        .max(80)
        .refine((v) => !isForbiddenPrototypeKey(v), 'Forbidden prototype key'),
      kind: AiActivityStepKindSchema,
      label: z.string().trim().min(1).max(120),
      detail: z.string().max(240).optional(),
      status: AiActivityStepStatusSchema,
      startedAt: IsoTimestampSchema,
      finishedAt: IsoTimestampSchema.optional(),
      durationMs: z.number().int().min(0).max(3_600_000).optional(),
    })
    .strict(),
);

export type AiActivityStep = z.infer<typeof AiActivityStepSchema>;

export const COACH_MEMORY_CATEGORIES = [
  'preference',
  'diet_habit',
  'injury_constraint',
  'schedule',
  'training_note',
  'goal_context',
] as const;

export type CoachMemoryCategory = (typeof COACH_MEMORY_CATEGORIES)[number];
export const CoachMemoryCategorySchema = z.enum(COACH_MEMORY_CATEGORIES);

export const CoachMemoryItemSchema = createSafeObjectPrecheck('coachMemory').pipe(
  z
    .object({
      memoryId: z
        .string()
        .trim()
        .min(1)
        .max(128)
        .refine((v) => !isForbiddenPrototypeKey(v), 'Forbidden prototype key'),
      category: CoachMemoryCategorySchema,
      content: z.string().trim().min(1).max(240),
      source: z.enum(['ai', 'user']),
      pinned: z.boolean(),
      updatedAt: IsoTimestampSchema,
      archived: z.boolean().optional(),
    })
    .strict(),
);

export type CoachMemoryItem = z.infer<typeof CoachMemoryItemSchema>;

export const ChatSessionSummarySchema = createSafeObjectPrecheck(
  'chatSessionSummary',
).pipe(
  z
    .object({
      summaryId: z.literal('current'),
      summaryText: z.string().max(1600),
      coveredUntilMessageId: z
        .string()
        .trim()
        .min(1)
        .max(128)
        .refine((v) => !isForbiddenPrototypeKey(v), 'Forbidden prototype key'),
      coveredMessageCount: z.number().int().min(0),
      compactedAt: IsoTimestampSchema,
      updatedAt: IsoTimestampSchema,
      compactionCount: z.number().int().min(0),
    })
    .strict(),
);

export type ChatSessionSummary = z.infer<typeof ChatSessionSummarySchema>;

export const ChatMessageStatusSchema = z.enum([
  'pending',
  'completed',
  'failed',
]);

export type ChatMessageStatus = z.infer<typeof ChatMessageStatusSchema>;

export const ChatMessageSchema = z
  .object({
    messageId: z.string().trim().min(1).max(128),
    role: z.enum(['user', 'assistant']),
    text: z.string().min(1).max(8000),
    createdAt: IsoTimestampSchema,
    status: ChatMessageStatusSchema.optional(),
    inReplyToMessageId: z.string().trim().min(1).max(128).optional(),
    proposals: z.array(ChatProposalSchema).max(10).optional(),
    activitySteps: z.array(AiActivityStepSchema).max(24).optional(),
  })
  .superRefine((message, ctx) => {
    const secretIssues = findSecretIssuesInPayload(message, 'message');
    for (const issue of secretIssues) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${issue.path}: ${issue.reason}`,
      });
    }
  });

export type ChatMessage = z.infer<typeof ChatMessageSchema>;
