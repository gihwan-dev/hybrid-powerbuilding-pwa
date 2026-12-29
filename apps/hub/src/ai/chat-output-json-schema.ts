import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  A2UI_COMPONENT_TYPES,
  A2UI_CREATED_BY,
  A2UI_MAX_DEPTH,
  A2UI_MAX_NODES,
  A2UI_SURFACE_IDS,
  COACH_MEMORY_CATEGORIES,
  CYCLE_PHASE_ORDER,
  ChatProposalSchema,
  CoachMemoryCategorySchema,
  DYNAMIC_FIELD_SAFETY_TAGS,
  DYNAMIC_FIELD_TYPES,
  DYNAMIC_FORM_FIELD_KEY_REGEX,
  DYNAMIC_FORM_MAX_FIELDS,
  DYNAMIC_FORM_SCHEMA_ID_REGEX,
  ISO_DATE_PATTERN,
  ISO_TIMESTAMP_PATTERN,
  TIME_HHMM_REGEX,
  WORKOUT_EXERCISE_ID_REGEX,
  WORKOUT_LOG_MERGE_MODES,
  WORKOUT_LOG_SESSION_KINDS,
  findPrototypePollutionPaths,
  findSecretIssuesInPayload,
  isForbiddenPrototypeKey,
} from '@liftlog/sync-protocol';
import { z } from 'zod';
import {
  AI_CYCLE_PROPOSAL_JSON_SCHEMA,
  type JsonSchemaObject,
  type TempJsonSchemaFile,
} from './output-json-schema';

export const HUB_CHAT_MAX_REPLY_LENGTH = 2000;
export const HUB_CHAT_MAX_PROPOSALS = 4;
export const HUB_CHAT_MAX_MEMORY_UPDATES = 5;
export const HUB_CHAT_MAX_SUMMARY_LENGTH = 1600;

export const ChatMemoryUpdateSchema = z
  .object({
    op: z.enum(['upsert', 'remove']),
    memoryId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .refine((v) => !isForbiddenPrototypeKey(v), 'Forbidden prototype key')
      .optional(),
    category: CoachMemoryCategorySchema,
    content: z.string().trim().min(1).max(240),
  })
  .strict();

export type ChatMemoryUpdate = z.infer<typeof ChatMemoryUpdateSchema>;

export const HubChatAiOutputSchema = z
  .object({
    replyText: z
      .string()
      .trim()
      .min(1, 'replyText must not be empty')
      .max(HUB_CHAT_MAX_REPLY_LENGTH),
    proposals: z
      .array(ChatProposalSchema)
      .max(HUB_CHAT_MAX_PROPOSALS)
      .optional()
      .default([]),
    memoryUpdates: z
      .array(ChatMemoryUpdateSchema)
      .max(HUB_CHAT_MAX_MEMORY_UPDATES)
      .optional(),
    sessionSummaryUpdate: z
      .string()
      .trim()
      .max(HUB_CHAT_MAX_SUMMARY_LENGTH)
      .optional(),
  })
  .strict()
  .superRefine((output, ctx) => {
    const protoPaths = findPrototypePollutionPaths(output, 'chat_ai_output');
    for (const protoPath of protoPaths) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Forbidden prototype pollution key at ${protoPath}`,
      });
    }

    const secretIssues = findSecretIssuesInPayload(output, 'chat_ai_output');
    for (const issue of secretIssues) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${issue.path}: ${issue.reason}`,
      });
    }
  });

export type HubChatAiOutput = z.infer<typeof HubChatAiOutputSchema>;

export const ChatCompactionAiOutputSchema = z
  .object({
    summaryText: z
      .string()
      .trim()
      .min(1, 'summaryText must not be empty')
      .max(HUB_CHAT_MAX_SUMMARY_LENGTH),
    memoryUpdates: z
      .array(ChatMemoryUpdateSchema)
      .max(HUB_CHAT_MAX_MEMORY_UPDATES)
      .optional(),
  })
  .strict()
  .superRefine((output, ctx) => {
    const protoPaths = findPrototypePollutionPaths(
      output,
      'chat_compaction_output',
    );
    for (const protoPath of protoPaths) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Forbidden prototype pollution key at ${protoPath}`,
      });
    }

    const secretIssues = findSecretIssuesInPayload(
      output,
      'chat_compaction_output',
    );
    for (const issue of secretIssues) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${issue.path}: ${issue.reason}`,
      });
    }
  });

export type ChatCompactionAiOutput = z.infer<
  typeof ChatCompactionAiOutputSchema
>;

const ISO_DATE_JSON_SCHEMA: JsonSchemaObject = {
  type: 'string',
  pattern: ISO_DATE_PATTERN.source,
};

const ISO_TIMESTAMP_JSON_SCHEMA: JsonSchemaObject = {
  type: 'string',
  pattern: ISO_TIMESTAMP_PATTERN.source,
};

const TIME_HHMM_JSON_SCHEMA: JsonSchemaObject = {
  type: 'string',
  pattern: TIME_HHMM_REGEX.source,
};

const DAILY_WORKOUT_EXERCISE_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: [
    'exerciseId',
    'name',
    'muscleGroup',
    'sets',
    'repsRange',
    'targetRir',
    'restSeconds',
    'alternatives',
  ],
  properties: {
    exerciseId: { type: 'string', minLength: 1, maxLength: 80 },
    name: { type: 'string', minLength: 1, maxLength: 100 },
    muscleGroup: { type: 'string', minLength: 1, maxLength: 48 },
    sets: { type: 'integer', minimum: 1, maximum: 12 },
    repsRange: { type: 'string', minLength: 1, maxLength: 32 },
    targetRir: { type: 'number', minimum: 0, maximum: 10 },
    suggestedWeightKg: { type: 'number', minimum: 0, maximum: 500 },
    restSeconds: { type: 'integer', minimum: 0, maximum: 600 },
    note: { type: 'string', maxLength: 300 },
    alternatives: {
      type: 'array',
      maxItems: 8,
      items: { type: 'string', minLength: 1, maxLength: 100 },
    },
  },
};

const DAILY_WORKOUT_PLAN_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: [
    'dateISO',
    'revision',
    'title',
    'focusSummary',
    'estimatedMinutes',
    'safetyBadges',
    'generatedBy',
    'generatedAt',
    'reason',
    'exercises',
  ],
  properties: {
    dateISO: ISO_DATE_JSON_SCHEMA,
    revision: { type: 'integer', minimum: 1 },
    title: { type: 'string', minLength: 1, maxLength: 120 },
    focusSummary: { type: 'string', minLength: 1, maxLength: 240 },
    estimatedMinutes: { type: 'integer', minimum: 5, maximum: 240 },
    cyclePhase: { type: 'string', enum: [...CYCLE_PHASE_ORDER] },
    safetyBadges: {
      type: 'array',
      maxItems: 12,
      items: { type: 'string', minLength: 1, maxLength: 64 },
    },
    generatedBy: { type: 'string', enum: ['ai', 'user'] },
    generatedAt: ISO_TIMESTAMP_JSON_SCHEMA,
    reason: { type: 'string', minLength: 1, maxLength: 400 },
    exercises: {
      type: 'array',
      maxItems: 20,
      items: DAILY_WORKOUT_EXERCISE_JSON_SCHEMA,
    },
  },
};

const MEAL_SLOT_ITEM_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'amountText', 'calories', 'carbsG', 'proteinG', 'fatG'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 100 },
    amountText: { type: 'string', minLength: 1, maxLength: 64 },
    calories: { type: 'number', minimum: 0, maximum: 5000 },
    carbsG: { type: 'number', minimum: 0, maximum: 1000 },
    proteinG: { type: 'number', minimum: 0, maximum: 500 },
    fatG: { type: 'number', minimum: 0, maximum: 500 },
  },
};

const MEAL_SLOT_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['slotId', 'timeHHMM', 'label', 'items', 'status'],
  properties: {
    slotId: { type: 'string', minLength: 1, maxLength: 64 },
    timeHHMM: TIME_HHMM_JSON_SCHEMA,
    label: { type: 'string', minLength: 1, maxLength: 80 },
    items: {
      type: 'array',
      maxItems: 20,
      items: MEAL_SLOT_ITEM_JSON_SCHEMA,
    },
    status: {
      type: 'string',
      enum: ['upcoming', 'completed', 'skipped', 'adjusted'],
    },
    adjustedBy: { type: 'string', enum: ['manual', 'ai'] },
    note: { type: 'string', maxLength: 300 },
  },
};

const DAILY_MEAL_TIMELINE_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: [
    'dateISO',
    'revision',
    'targetCalories',
    'targetCarbsG',
    'targetProteinG',
    'targetFatG',
    'slots',
    'updatedAt',
  ],
  properties: {
    dateISO: ISO_DATE_JSON_SCHEMA,
    revision: { type: 'integer', minimum: 1 },
    targetCalories: { type: 'number', minimum: 0, maximum: 12000 },
    targetCarbsG: { type: 'number', minimum: 0, maximum: 2000 },
    targetProteinG: { type: 'number', minimum: 0, maximum: 1000 },
    targetFatG: { type: 'number', minimum: 0, maximum: 1000 },
    slots: {
      type: 'array',
      maxItems: 12,
      items: MEAL_SLOT_JSON_SCHEMA,
    },
    updatedAt: ISO_TIMESTAMP_JSON_SCHEMA,
    reason: { type: 'string', maxLength: 400 },
  },
};

const DIET_PROFILE_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: [
    'goalSummary',
    'dailyCalories',
    'carbsG',
    'proteinG',
    'fatG',
    'preferredFoods',
    'avoidedFoods',
    'mealTimes',
    'updatedAt',
  ],
  properties: {
    goalSummary: { type: 'string', minLength: 1, maxLength: 240 },
    dailyCalories: { type: 'number', minimum: 0, maximum: 12000 },
    carbsG: { type: 'number', minimum: 0, maximum: 2000 },
    proteinG: { type: 'number', minimum: 0, maximum: 1000 },
    fatG: { type: 'number', minimum: 0, maximum: 1000 },
    preferredFoods: {
      type: 'array',
      maxItems: 40,
      items: { type: 'string', minLength: 1, maxLength: 80 },
    },
    avoidedFoods: {
      type: 'array',
      maxItems: 40,
      items: { type: 'string', minLength: 1, maxLength: 80 },
    },
    mealTimes: {
      type: 'array',
      maxItems: 12,
      items: TIME_HHMM_JSON_SCHEMA,
    },
    notes: { type: 'string', maxLength: 600 },
    updatedAt: ISO_TIMESTAMP_JSON_SCHEMA,
  },
};

const DYNAMIC_FIELD_VALUE_JSON_SCHEMA: JsonSchemaObject = {
  anyOf: [
    { type: 'number' },
    { type: 'string', maxLength: 1000 },
    { type: 'boolean' },
    {
      type: 'array',
      maxItems: 32,
      items: { type: 'string', maxLength: 120 },
    },
  ],
};

const DYNAMIC_FIELD_OPTION_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['value', 'label'],
  properties: {
    value: { type: 'string', minLength: 1, maxLength: 64 },
    label: { type: 'string', minLength: 1, maxLength: 80 },
  },
};

const DYNAMIC_FORM_FIELD_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['key', 'label', 'type'],
  properties: {
    key: { type: 'string', pattern: DYNAMIC_FORM_FIELD_KEY_REGEX.source },
    label: { type: 'string', minLength: 1, maxLength: 80 },
    type: { type: 'string', enum: [...DYNAMIC_FIELD_TYPES] },
    unit: { type: 'string', minLength: 1, maxLength: 24 },
    min: { type: 'number' },
    max: { type: 'number' },
    step: { type: 'number', exclusiveMinimum: 0 },
    required: { type: 'boolean' },
    options: {
      type: 'array',
      maxItems: 24,
      items: DYNAMIC_FIELD_OPTION_JSON_SCHEMA,
    },
    placeholder: { type: 'string', maxLength: 120 },
    defaultValue: DYNAMIC_FIELD_VALUE_JSON_SCHEMA,
    safetyTag: { type: 'string', enum: [...DYNAMIC_FIELD_SAFETY_TAGS] },
    bodyRegion: { type: 'string', minLength: 1, maxLength: 64 },
  },
};

const DYNAMIC_FORM_SCHEMA_DEF_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: [
    'schemaId',
    'version',
    'title',
    'targetSurfaceId',
    'createdBy',
    'createdAt',
    'updatedAt',
    'fields',
  ],
  properties: {
    schemaId: { type: 'string', pattern: DYNAMIC_FORM_SCHEMA_ID_REGEX.source },
    version: { type: 'integer', minimum: 1 },
    title: { type: 'string', minLength: 1, maxLength: 120 },
    description: { type: 'string', maxLength: 400 },
    targetSurfaceId: { type: 'string', enum: [...A2UI_SURFACE_IDS] },
    createdBy: { type: 'string', enum: [...A2UI_CREATED_BY] },
    createdAt: ISO_TIMESTAMP_JSON_SCHEMA,
    updatedAt: ISO_TIMESTAMP_JSON_SCHEMA,
    archived: { type: 'boolean' },
    fields: {
      type: 'array',
      minItems: 1,
      maxItems: DYNAMIC_FORM_MAX_FIELDS,
      items: DYNAMIC_FORM_FIELD_JSON_SCHEMA,
    },
  },
};

/**
 * Unrolls A2UINode schema to `A2UI_MAX_DEPTH` (4) levels without recursive `$ref`
 * so structured-output engines (`agy --json-schema`) can compile it deterministically
 * while enforcing the maximum depth limit.
 */
function buildA2uiNodeJsonSchema(depth: number): JsonSchemaObject {
  const properties: Record<string, unknown> = {
    id: { type: 'string', minLength: 1, maxLength: 80 },
    type: { type: 'string', enum: [...A2UI_COMPONENT_TYPES] },
    props: { type: 'object', additionalProperties: true },
  };

  if (depth < A2UI_MAX_DEPTH) {
    properties.children = {
      type: 'array',
      maxItems: A2UI_MAX_NODES,
      items: buildA2uiNodeJsonSchema(depth + 1),
    };
  }

  return {
    type: 'object',
    additionalProperties: false,
    required: ['id', 'type'],
    properties,
  };
}

const A2UI_SURFACE_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['surfaceId', 'revision', 'createdBy', 'updatedAt', 'nodes'],
  properties: {
    surfaceId: { type: 'string', enum: [...A2UI_SURFACE_IDS] },
    revision: { type: 'integer', minimum: 1 },
    title: { type: 'string', minLength: 1, maxLength: 120 },
    createdBy: { type: 'string', enum: [...A2UI_CREATED_BY] },
    updatedAt: ISO_TIMESTAMP_JSON_SCHEMA,
    schemaId: { type: 'string', pattern: DYNAMIC_FORM_SCHEMA_ID_REGEX.source },
    nodes: {
      type: 'array',
      minItems: 1,
      maxItems: A2UI_MAX_NODES,
      items: buildA2uiNodeJsonSchema(1),
    },
  },
};

const WORKOUT_LOG_COMPLETION_SET_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['setNumber', 'weightKg', 'reps'],
  properties: {
    setNumber: { type: 'integer', minimum: 1, maximum: 30 },
    weightKg: { type: 'number', minimum: 0, maximum: 1000 },
    reps: { type: 'integer', minimum: 1, maximum: 200 },
    rir: { type: 'number', minimum: 0, maximum: 10 },
    isWarmup: { type: 'boolean' },
  },
};

const WORKOUT_LOG_COMPLETION_EXERCISE_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['exerciseId', 'name', 'muscleGroup', 'sets'],
  properties: {
    exerciseId: { type: 'string', pattern: WORKOUT_EXERCISE_ID_REGEX.source },
    name: { type: 'string', minLength: 1, maxLength: 100 },
    muscleGroup: { type: 'string', minLength: 1, maxLength: 48 },
    note: { type: 'string', maxLength: 300 },
    sets: {
      type: 'array',
      minItems: 1,
      maxItems: 20,
      items: WORKOUT_LOG_COMPLETION_SET_JSON_SCHEMA,
    },
  },
};

const WORKOUT_LOG_COMPLETION_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: [
    'dateISO',
    'title',
    'sessionKind',
    'mergeMode',
    'exercises',
    'updatedAt',
  ],
  properties: {
    dateISO: ISO_DATE_JSON_SCHEMA,
    title: { type: 'string', minLength: 1, maxLength: 120 },
    sessionKind: { type: 'string', enum: [...WORKOUT_LOG_SESSION_KINDS] },
    mergeMode: { type: 'string', enum: [...WORKOUT_LOG_MERGE_MODES] },
    durationMinutes: { type: 'integer', minimum: 1, maximum: 360 },
    overallNotes: { type: 'string', maxLength: 600 },
    exercises: {
      type: 'array',
      minItems: 1,
      maxItems: 20,
      items: WORKOUT_LOG_COMPLETION_EXERCISE_JSON_SCHEMA,
    },
    updatedAt: ISO_TIMESTAMP_JSON_SCHEMA,
  },
};

const WORKOUT_PLAN_PROPOSAL_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'proposalId', 'summary', 'plan'],
  properties: {
    kind: { type: 'string', enum: ['workout_plan'] },
    proposalId: { type: 'string', minLength: 1, maxLength: 128 },
    summary: { type: 'string', minLength: 1, maxLength: 240 },
    plan: DAILY_WORKOUT_PLAN_JSON_SCHEMA,
  },
};

const WORKOUT_LOG_COMPLETION_PROPOSAL_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'proposalId', 'summary', 'completion'],
  properties: {
    kind: { type: 'string', enum: ['workout_log_completion'] },
    proposalId: { type: 'string', minLength: 1, maxLength: 128 },
    summary: { type: 'string', minLength: 1, maxLength: 240 },
    completion: WORKOUT_LOG_COMPLETION_JSON_SCHEMA,
  },
};

const MEAL_TIMELINE_PROPOSAL_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'proposalId', 'summary', 'timeline'],
  properties: {
    kind: { type: 'string', enum: ['meal_timeline'] },
    proposalId: { type: 'string', minLength: 1, maxLength: 128 },
    summary: { type: 'string', minLength: 1, maxLength: 240 },
    timeline: DAILY_MEAL_TIMELINE_JSON_SCHEMA,
  },
};

const DIET_PROFILE_PROPOSAL_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'proposalId', 'summary', 'profile'],
  properties: {
    kind: { type: 'string', enum: ['diet_profile'] },
    proposalId: { type: 'string', minLength: 1, maxLength: 128 },
    summary: { type: 'string', minLength: 1, maxLength: 240 },
    profile: DIET_PROFILE_JSON_SCHEMA,
  },
};

const CYCLE_DIRECTION_PROPOSAL_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'proposalId', 'summary', 'proposal'],
  properties: {
    kind: { type: 'string', enum: ['cycle_direction'] },
    proposalId: { type: 'string', minLength: 1, maxLength: 128 },
    summary: { type: 'string', minLength: 1, maxLength: 240 },
    proposal: AI_CYCLE_PROPOSAL_JSON_SCHEMA,
  },
};

const DYNAMIC_FORM_SCHEMA_PROPOSAL_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'proposalId', 'summary', 'schema'],
  properties: {
    kind: { type: 'string', enum: ['dynamic_form_schema'] },
    proposalId: { type: 'string', minLength: 1, maxLength: 128 },
    summary: { type: 'string', minLength: 1, maxLength: 240 },
    schema: DYNAMIC_FORM_SCHEMA_DEF_JSON_SCHEMA,
  },
};

const A2UI_SURFACE_PROPOSAL_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'proposalId', 'summary', 'surface'],
  properties: {
    kind: { type: 'string', enum: ['a2ui_surface'] },
    proposalId: { type: 'string', minLength: 1, maxLength: 128 },
    summary: { type: 'string', minLength: 1, maxLength: 240 },
    surface: A2UI_SURFACE_JSON_SCHEMA,
  },
};

const CHAT_MEMORY_UPDATE_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['op', 'category', 'content'],
  properties: {
    op: { type: 'string', enum: ['upsert', 'remove'] },
    memoryId: { type: 'string', minLength: 1, maxLength: 128 },
    category: { type: 'string', enum: [...COACH_MEMORY_CATEGORIES] },
    content: { type: 'string', minLength: 1, maxLength: 240 },
  },
};

/**
 * JSON Schema matching `HubChatAiOutputSchema` for enforcing structured chat
 * responses and v3 proposal cards on AI CLI providers such as `agy --json-schema`.
 */
export const HUB_CHAT_AI_OUTPUT_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['replyText'],
  properties: {
    replyText: {
      type: 'string',
      minLength: 1,
      maxLength: HUB_CHAT_MAX_REPLY_LENGTH,
    },
    proposals: {
      type: 'array',
      maxItems: HUB_CHAT_MAX_PROPOSALS,
      items: {
        anyOf: [
          WORKOUT_PLAN_PROPOSAL_JSON_SCHEMA,
          WORKOUT_LOG_COMPLETION_PROPOSAL_JSON_SCHEMA,
          MEAL_TIMELINE_PROPOSAL_JSON_SCHEMA,
          DIET_PROFILE_PROPOSAL_JSON_SCHEMA,
          CYCLE_DIRECTION_PROPOSAL_JSON_SCHEMA,
          DYNAMIC_FORM_SCHEMA_PROPOSAL_JSON_SCHEMA,
          A2UI_SURFACE_PROPOSAL_JSON_SCHEMA,
        ],
      },
    },
    memoryUpdates: {
      type: 'array',
      maxItems: HUB_CHAT_MAX_MEMORY_UPDATES,
      items: CHAT_MEMORY_UPDATE_JSON_SCHEMA,
    },
    sessionSummaryUpdate: {
      type: 'string',
      maxLength: HUB_CHAT_MAX_SUMMARY_LENGTH,
    },
  },
};

export const HUB_CHAT_AI_OUTPUT_JSON_SCHEMA_STRING = JSON.stringify(
  HUB_CHAT_AI_OUTPUT_JSON_SCHEMA,
);

export const CHAT_COMPACTION_OUTPUT_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['summaryText'],
  properties: {
    summaryText: {
      type: 'string',
      minLength: 1,
      maxLength: HUB_CHAT_MAX_SUMMARY_LENGTH,
    },
    memoryUpdates: {
      type: 'array',
      maxItems: HUB_CHAT_MAX_MEMORY_UPDATES,
      items: CHAT_MEMORY_UPDATE_JSON_SCHEMA,
    },
  },
};

export const CHAT_COMPACTION_OUTPUT_JSON_SCHEMA_STRING = JSON.stringify(
  CHAT_COMPACTION_OUTPUT_JSON_SCHEMA,
);

export function writeChatCompactionOutputJsonSchemaFile(
  baseDir: string = os.tmpdir(),
): TempJsonSchemaFile {
  fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  const filePath = path.join(
    baseDir,
    `liftlog-chat-compaction-schema-${crypto.randomUUID()}.json`,
  );
  fs.writeFileSync(filePath, CHAT_COMPACTION_OUTPUT_JSON_SCHEMA_STRING, {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'wx',
  });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Best-effort
  }

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    try {
      fs.rmSync(filePath, { force: true });
    } catch {
      // Ignore cleanup errors
    }
  };

  return { filePath, cleanup };
}

/**
 * Writes `HUB_CHAT_AI_OUTPUT_JSON_SCHEMA` to a unique 0o600 temporary JSON file
 * and returns a cleanup callback that deletes the file.
 */
export function writeHubChatAiOutputJsonSchemaFile(
  baseDir: string = os.tmpdir(),
): TempJsonSchemaFile {
  fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  const filePath = path.join(
    baseDir,
    `liftlog-chat-output-schema-${crypto.randomUUID()}.json`,
  );
  fs.writeFileSync(filePath, HUB_CHAT_AI_OUTPUT_JSON_SCHEMA_STRING, {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'wx',
  });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Best-effort on platforms where chmod may not apply
  }

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    try {
      fs.rmSync(filePath, { force: true });
    } catch {
      // Ignore cleanup errors when file was already removed
    }
  };

  return { filePath, cleanup };
}
