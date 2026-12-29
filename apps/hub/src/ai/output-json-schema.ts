import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AI_DAY_KEYS,
  CYCLE_PHASE_ORDER,
  ISO_DATE_PATTERN,
} from '@liftlog/sync-protocol';

export type JsonSchemaObject = Record<string, unknown>;

const ISO_DATE_JSON_SCHEMA: JsonSchemaObject = {
  type: 'string',
  pattern: ISO_DATE_PATTERN.source,
};

const NULLABLE_ISO_DATE_JSON_SCHEMA: JsonSchemaObject = {
  anyOf: [
    { type: 'string', pattern: ISO_DATE_PATTERN.source },
    { type: 'null' },
  ],
};

const NULLABLE_STRING_JSON_SCHEMA: JsonSchemaObject = {
  anyOf: [{ type: 'string' }, { type: 'null' }],
};

const AI_EXERCISE_OVERRIDE_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['exerciseId', 'reason'],
  properties: {
    exerciseId: { type: 'string', minLength: 1 },
    weightKg: { type: 'number', minimum: 0 },
    weightDeltaKg: { type: 'number' },
    sets: { type: 'integer', minimum: 1, maximum: 12 },
    reps: { type: 'integer', minimum: 1, maximum: 100 },
    repsMin: { type: 'integer', minimum: 1, maximum: 100 },
    repsMax: { type: 'integer', minimum: 1, maximum: 100 },
    rpe: { type: 'number', minimum: 1, maximum: 10 },
    targetRirMin: { type: 'number', minimum: 0, maximum: 10 },
    targetRirMax: { type: 'number', minimum: 0, maximum: 10 },
    useAlternative: { type: 'boolean' },
    replaceExerciseId: { type: 'string', minLength: 1 },
    exerciseName: { type: 'string', minLength: 1 },
    deload: { type: 'boolean' },
    intensityNote: { type: 'string' },
    reason: { type: 'string', minLength: 1 },
  },
};

const AI_SESSION_OVERRIDE_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['reason', 'exerciseOverrides'],
  anyOf: [
    { required: ['targetDateISO'] },
    { required: ['dayKey'] },
    { required: ['templateId'] },
  ],
  properties: {
    targetDateISO: ISO_DATE_JSON_SCHEMA,
    dayKey: { type: 'string', enum: [...AI_DAY_KEYS] },
    templateId: { type: 'string', minLength: 1 },
    suggestedTemplateId: { type: 'string', minLength: 1 },
    deload: { type: 'boolean' },
    intensityNote: { type: 'string' },
    reason: { type: 'string', minLength: 1 },
    exerciseOverrides: {
      type: 'array',
      items: AI_EXERCISE_OVERRIDE_JSON_SCHEMA,
    },
  },
};

const AI_PLAN_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: [
    'schemaVersion',
    'revision',
    'generatedAt',
    'basedOnLogDate',
    'summary',
    'sessionOverrides',
  ],
  properties: {
    schemaVersion: { type: 'integer', enum: [1] },
    revision: { type: 'string', minLength: 1 },
    generatedAt: { type: 'string', minLength: 1 },
    basedOnLogDate: NULLABLE_ISO_DATE_JSON_SCHEMA,
    summary: { type: 'string', minLength: 1 },
    coachingNote: { type: 'string' },
    sessionOverrides: {
      type: 'array',
      items: AI_SESSION_OVERRIDE_JSON_SCHEMA,
    },
  },
};

const AI_CYCLE_WEEKLY_ADJUSTMENTS_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: [
    'repRange',
    'rirTarget',
    'volumeBand',
    'hiitPerWeek',
    'dietAlignment',
  ],
  properties: {
    repRange: { type: 'string', minLength: 1 },
    rirTarget: { type: 'string', minLength: 1 },
    volumeBand: { type: 'string', minLength: 1 },
    hiitPerWeek: { type: 'string', minLength: 1 },
    dietAlignment: { type: 'string', minLength: 1 },
  },
};

const AI_CYCLE_ALTERNATIVE_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['phase', 'title', 'whenToPick'],
  properties: {
    phase: { type: 'string', enum: [...CYCLE_PHASE_ORDER] },
    title: { type: 'string', minLength: 1 },
    whenToPick: { type: 'string', minLength: 1 },
  },
};

export const AI_CYCLE_PROPOSAL_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: [
    'proposalId',
    'createdAt',
    'recommendedPhase',
    'plannedWeeks',
    'title',
    'rationaleMetrics',
    'weeklyAdjustments',
    'alternatives',
  ],
  properties: {
    proposalId: { type: 'string', minLength: 1 },
    createdAt: { type: 'string', minLength: 1 },
    recommendedPhase: { type: 'string', enum: [...CYCLE_PHASE_ORDER] },
    plannedWeeks: { type: 'integer', minimum: 1, maximum: 8 },
    title: { type: 'string', minLength: 1 },
    rationaleMetrics: {
      type: 'array',
      items: { type: 'string', minLength: 1 },
    },
    weeklyAdjustments: AI_CYCLE_WEEKLY_ADJUSTMENTS_JSON_SCHEMA,
    alternatives: {
      type: 'array',
      items: AI_CYCLE_ALTERNATIVE_JSON_SCHEMA,
    },
    cautionNote: NULLABLE_STRING_JSON_SCHEMA,
    expiresAt: NULLABLE_STRING_JSON_SCHEMA,
  },
};

const AI_COACH_SECTIONS_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['training', 'recovery', 'nextFocus'],
  properties: {
    training: { type: 'string', minLength: 1 },
    recovery: { type: 'string', minLength: 1 },
    nutrition: { type: 'string' },
    nextFocus: { type: 'string', minLength: 1 },
  },
};

const AI_COACH_REQUEST_REPLY_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['requestId', 'answer'],
  properties: {
    requestId: { type: 'string', minLength: 1 },
    answer: { type: 'string', minLength: 1 },
  },
};

const AI_COACH_REPORT_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: [
    'schemaVersion',
    'revision',
    'generatedAt',
    'basedOnLogDate',
    'headline',
    'sections',
    'actionItems',
    'handledRequestIds',
    'replyToRequests',
  ],
  properties: {
    schemaVersion: { type: 'integer', enum: [1] },
    revision: { type: 'string', minLength: 1 },
    generatedAt: { type: 'string', minLength: 1 },
    basedOnLogDate: NULLABLE_ISO_DATE_JSON_SCHEMA,
    headline: { type: 'string', minLength: 1 },
    sections: AI_COACH_SECTIONS_JSON_SCHEMA,
    actionItems: {
      type: 'array',
      items: { type: 'string', minLength: 1 },
    },
    handledRequestIds: {
      type: 'array',
      items: { type: 'string', minLength: 1 },
    },
    replyToRequests: {
      type: 'array',
      items: AI_COACH_REQUEST_REPLY_JSON_SCHEMA,
    },
    cycleProposal: AI_CYCLE_PROPOSAL_JSON_SCHEMA,
  },
};

/**
 * JSON Schema matching `AiPipelineOutputSchema` (`@liftlog/sync-protocol`)
 * for enforcing structured output on AI CLI providers such as `agy --json-schema`.
 */
export const AI_PIPELINE_OUTPUT_JSON_SCHEMA: JsonSchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['aiPlan', 'aiCoach'],
  properties: {
    aiPlan: AI_PLAN_JSON_SCHEMA,
    aiCoach: AI_COACH_REPORT_JSON_SCHEMA,
  },
};

export const AI_PIPELINE_OUTPUT_JSON_SCHEMA_STRING = JSON.stringify(
  AI_PIPELINE_OUTPUT_JSON_SCHEMA,
);

export interface TempJsonSchemaFile {
  filePath: string;
  cleanup: () => void;
}

/**
 * Writes `AI_PIPELINE_OUTPUT_JSON_SCHEMA` to a unique 0o600 temporary JSON file
 * and returns a cleanup callback that deletes the file.
 */
export function writeAiPipelineOutputJsonSchemaFile(
  baseDir: string = os.tmpdir(),
): TempJsonSchemaFile {
  fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  const filePath = path.join(
    baseDir,
    `liftlog-ai-output-schema-${crypto.randomUUID()}.json`,
  );
  fs.writeFileSync(filePath, AI_PIPELINE_OUTPUT_JSON_SCHEMA_STRING, {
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
